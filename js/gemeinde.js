import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { leafTexture, leafMaterial, makeRng, NOISE_GLSL } from './look.js';

// Die ganze Gemeinde Pinnow als begehbare Welt (data/gemeinde/, erzeugt mit tools/build_gemeinde.py).
// 250-m-Kacheln werden rund um den Spieler geladen und in der Ferne gröber gezeichnet:
// Gelände (2 m, 4 m, 8 m, 16 m Raster), Häuser mit Fenstern, Bäume, Straßen und Wege, Seen.
// Die 100 m um die Dorfstraße 2 bleiben aus dorfstrasse-2.json (fein, mit Gras und Dingen von den Fotos).
// An der Gemeindegrenze steht ein leuchtender Vorhang: weiter geht es nicht.

// Bodenarten wie in tools/build_gemeinde.py
export const GRASS = 0, MEADOW = 1, FIELD = 2, SAND = 3, PAVED = 4, FOREST = 5, WATER = 6, REED = 7, GREENFIELD = 8, NONE = 255;
const SOIL = [0x4f7032, 0x7d8a4a, 0x8a7656, 0xa89c84, 0x8f8b84, 0x3f5229, 0x3d6680, 0x66793c, 0x62843a];
const ROAD_COLORS = [0x77767a, 0x8f8b84, 0xa8997a, 0x86735a];      // Asphalt, Pflaster, Sand/Schotter, Erdweg
const CROWNS = [0x5f8a3e, 0x6a9446, 0x527a36, 0x77a050, 0x4a6e32, 0x688c44];
const CONIFER = [0x3d5a34, 0x46633a, 0x36502e];
const KIND_TINT = { obst: 0x8bb05a, mistel: 0x7d9a4e, linde: 0x5f8a3e };
const TRUNK = 0x5a4636;
const CELL = 8;                    // Raster für Stämme und Kronen (Kollision)

export async function makeGemeinde(env) {
  const meta = await (await fetch('data/gemeinde/meta.json', { cache: 'no-cache' })).json();
  const { tile: TS, step: ST, n: NP, core: CORE } = meta;
  const [nwx, nwz] = meta.nw;
  const border = meta.border;
  const tiles = new Map();         // "i_j" -> Kachel
  for (const [i, j, inside] of meta.tiles) tiles.set(i + '_' + j, { i, j, inside, x: nwx + i * TS, z: nwz + j * TS, state: 'none' });
  const grid = new Map();          // Kollision: Zelle -> {trunks, blobs}
  const group = new THREE.Group();
  env.scene.add(group);
  let busy = 0;

  // Grenze: schneller Test mit Kantenliste in Streifen
  const bx = border.map((p) => p[0]), bz = border.map((p) => p[1]);
  const bbox = [Math.min(...bx), Math.max(...bx), Math.min(...bz), Math.max(...bz)];
  const BAND = 50, bands = new Map();
  border.forEach((a, k) => {
    const b = border[(k + 1) % border.length];
    for (let s = Math.floor(Math.min(a[1], b[1]) / BAND); s <= Math.floor(Math.max(a[1], b[1]) / BAND); s++) {
      if (!bands.has(s)) bands.set(s, []);
      bands.get(s).push([a[0], a[1], b[0], b[1]]);
    }
  });
  function inside(x, z) {
    if (x < bbox[0] || x > bbox[1] || z < bbox[2] || z > bbox[3]) return false;
    let c = false;
    for (const [xa, za, xb, zb] of bands.get(Math.floor(z / BAND)) || [])
      if ((za > z) !== (zb > z) && x < ((xb - xa) * (z - za)) / (zb - za) + xa) c = !c;
    return c;
  }
  /** Abstand zur Grenze (m), nur für die Nähe gedacht */
  function borderDist(x, z) {
    let best = Infinity;
    for (let s = Math.floor(z / BAND) - 1; s <= Math.floor(z / BAND) + 1; s++)
      for (const [xa, za, xb, zb] of bands.get(s) || []) {
        const ex = xb - xa, ez = zb - za, L2 = ex * ex + ez * ez || 1;
        const t = Math.max(0, Math.min(1, ((x - xa) * ex + (z - za) * ez) / L2));
        best = Math.min(best, Math.hypot(x - xa - ex * t, z - za - ez * t));
      }
    return best;
  }

  const tileAt = (x, z) => tiles.get(Math.floor((x - nwx) / TS) + '_' + Math.floor((z - nwz) / TS));

  // Höhe genau wie das feinste Netz: jede 2-m-Zelle in zwei Dreiecke geteilt
  function sample(t, x, z, what) {
    const fx = (x - t.x) / ST, fz = (z - t.z) / ST;
    const c = Math.min(NP - 2, Math.max(0, Math.floor(fx))), r = Math.min(NP - 2, Math.max(0, Math.floor(fz)));
    const u = fx - c, v = fz - r;
    if (what === 'c') return t.c[(r + (v > 0.5 ? 1 : 0)) * NP + c + (u > 0.5 ? 1 : 0)];
    const h = t.h, k = r * NP + c;
    const h00 = h[k], h10 = h[k + 1], h01 = h[k + NP], h11 = h[k + NP + 1];
    const y = u + v < 1 ? h00 + (h10 - h00) * u + (h01 - h00) * v : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
    return y / 100;
  }
  function heightAt(x, z) {
    const t = tileAt(x, z);
    if (!t || !t.h) return null;
    if (sample(t, x, z, 'c') === NONE) return null;
    return sample(t, x, z, 'h');
  }
  function classAt(x, z) {
    const t = tileAt(x, z);
    return t && t.c ? sample(t, x, z, 'c') : NONE;
  }

  // ---------- Kollision: Häuser je Kachel, Stämme und Kronen im 8-m-Raster ----------
  function housesNear(x, z) {
    const out = [];
    const i0 = Math.floor((x - nwx) / TS), j0 = Math.floor((z - nwz) / TS);
    for (let i = i0 - 1; i <= i0 + 1; i++) for (let j = j0 - 1; j <= j0 + 1; j++) {
      const t = tiles.get(i + '_' + j);
      if (t && t.houseEntries) for (const h of t.houseEntries) out.push(h);
    }
    return out;
  }
  const near = (x, z, kind, out = []) => {
    const ci = Math.floor(x / CELL), cj = Math.floor(z / CELL);
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
      const g = grid.get(i * 100000 + j);
      if (g) for (const o of g[kind]) out.push(o);
    }
    return out;
  };
  const putGrid = (t, kind, o) => {
    const key = Math.floor(o.x / CELL) * 100000 + Math.floor(o.z / CELL);
    if (!grid.has(key)) grid.set(key, { trunks: [], blobs: [] });
    grid.get(key)[kind].push(o);
    t.keys.add(key);
  };

  async function loadData(t) {
    t.state = 'loading';
    busy++;
    try {
      const d = await (await fetch(`data/gemeinde/t_${t.i}_${t.j}.json`)).json();
      const raw = (s) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
      t.h = new Int16Array(raw(d.h).buffer);
      t.c = raw(d.c);
      t.d = d;
      t.keys = new Set();
      t.houseEntries = env.houseEntries(d.houses);
      const r = makeRng(t.i * 1000 + t.j);
      t.trees = d.trees.map(([x, z, g, bottom, top, rad]) => {
        // Baumart nach den Straßenfotos (env.treeKind), sonst zufällig ein Teil Nadelbäume
        const kind = env.treeKind?.(x, z, top, bottom, rad) ?? null, roll = r();
        const conifer = kind ? kind === 'fichte' || kind === 'thuja' : roll < 0.22 && top > 9;
        const hh = Math.max(1.5, top - bottom);
        const tr = { x, z, g, bottom, top, rad: kind === 'thuja' ? Math.min(rad, 1.1) : conifer ? rad * 0.7 : rad, hh, conifer, kind, cy: g + bottom + hh * 0.5, ry: hh * 0.55, tint: r() };
        putGrid(t, 'trunks', { x, z, r: 0.12 + top * 0.012, top: g + bottom + hh * 0.45 });
        putGrid(t, 'blobs', { x, y: tr.cy, z, rx: tr.rad * 0.8, ry: tr.ry * 0.85, rz: tr.rad * 0.8 });
        return tr;
      });
      t.bushes = d.bushes.map(([x, z, g, h]) => {
        const hh = Math.max(0.7, h);
        putGrid(t, 'blobs', { x, y: g + hh * 0.5, z, rx: 0.9, ry: hh * 0.5, rz: 0.9, bush: true });
        return { x, z, g, hh, tint: r() };
      });
      t.state = 'data';
    } catch (err) {
      console.warn('Kachel', t.i, t.j, err);
      t.state = 'error';
    }
    busy--;
  }
  function dropData(t) {
    dropMeshes(t);
    for (const key of t.keys || []) {
      const g = grid.get(key);
      if (!g) continue;
      g.trunks = g.trunks.filter((o) => !inTile(t, o));
      g.blobs = g.blobs.filter((o) => !inTile(t, o));
    }
    t.h = t.c = t.d = t.trees = t.bushes = t.houseEntries = null;
    t.keys = null;
    t.state = 'none';
  }
  const inTile = (t, o) => o.x >= t.x && o.x < t.x + TS && o.z >= t.z && o.z < t.z + TS;
  const dispose = (obj) => {
    if (!obj) return;
    group.remove(obj);
    obj.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  };
  function dropMeshes(t) {
    for (const k of ['ground', 'houses', 'trees3', 'cards', 'roads', 'curtain']) { dispose(t[k]); t[k] = null; }
    t.lod = 0; t.win = t.fine = false;
  }

  // ---------- Gelände ----------
  function buildGround(t, s) {
    const idx = [];
    for (let k = 0; k < NP - 1; k += s) idx.push(k);
    idx.push(NP - 1);
    const m = idx.length;
    const pos = new Float32Array(m * m * 3), col = new Float32Array(m * m * 3), c = new THREE.Color();
    const keep = new Uint8Array(m * m), wet = new Uint8Array(m * m);
    for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) {
      const k = idx[a] * NP + idx[b], v = a * m + b;
      const x = t.x + idx[b] * ST, z = t.z + idx[a] * ST;
      pos[v * 3] = x; pos[v * 3 + 1] = t.h[k] / 100; pos[v * 3 + 2] = z;
      const cl = t.c[k];
      keep[v] = cl !== NONE && Math.hypot(x, z) > CORE - 2.5 ? 1 : 0;
      wet[v] = cl === WATER ? 1 : 0;
      c.setHex(SOIL[cl === NONE ? MEADOW : cl]);
      col[v * 3] = c.r; col[v * 3 + 1] = c.g; col[v * 3 + 2] = c.b;
    }
    const tri = [], water = [];
    for (let a = 0; a < m - 1; a++) for (let b = 0; b < m - 1; b++) {
      const v00 = a * m + b, v10 = v00 + 1, v01 = v00 + m, v11 = v01 + 1;
      const all = [v00, v10, v01, v11];
      if (all.some((v) => !keep[v])) {
        // ganz in der Mitte (Dorfstraße 2) oder außerhalb des Randstreifens: weglassen
        if (all.every((v) => !keep[v]) || all.some((v) => t.c[idx[Math.floor(v / m)] * NP + idx[v % m]] === NONE)) continue;
      }
      // Reihenfolge so, dass die Vorderseite nach oben zeigt; Teilung der Zelle wie in sample()
      if (all.every((v) => wet[v])) { water.push(v00, v01, v10, v11, v10, v01); continue; }
      tri.push(v00, v01, v10, v11, v10, v01);
    }
    // Schürzen an den Kachelkanten gegen Spalten zwischen fein und grob gezeichneten Kacheln
    const extra = [], ecol = [];
    const skirt = (va, vb) => {
      if (!keep[va] || !keep[vb]) return;
      // eigene Punkte (oben und unten), damit die Schürze die Schattierung des Bodens nicht verfälscht
      const base = m * m + extra.length / 3;
      for (const v of [va, vb]) for (const dy of [0, -3]) {
        extra.push(pos[v * 3], pos[v * 3 + 1] + dy, pos[v * 3 + 2]);
        ecol.push(col[v * 3], col[v * 3 + 1], col[v * 3 + 2]);
      }
      tri.push(base, base + 2, base + 1, base + 2, base + 3, base + 1, base + 2, base, base + 1, base + 3, base + 2, base + 1);
    };
    for (let k = 0; k < m - 1; k++) {
      skirt(k + 1, k); skirt((m - 1) * m + k, (m - 1) * m + k + 1);
      skirt(k * m, (k + 1) * m); skirt((k + 1) * m + m - 1, k * m + m - 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([...pos, ...extra], 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute([...col, ...ecol], 3));
    g.setIndex(tri);
    g.computeVertexNormals();
    const nrm = g.attributes.normal;
    for (let v = m * m; v < nrm.count; v++) nrm.setXYZ(v, 0, 1, 0);    // Schürzen hell wie ebener Boden
    const out = new THREE.Group();
    const mesh = new THREE.Mesh(g, env.groundMaterial);
    mesh.receiveShadow = true;
    out.add(mesh);
    if (water.length) {
      const wg = new THREE.BufferGeometry();
      wg.setAttribute('position', new THREE.Float32BufferAttribute(pos.map((v, i) => (i % 3 === 1 ? v + 0.02 : v)), 3));
      wg.setIndex(water);
      wg.computeVertexNormals();
      const w = new THREE.Mesh(wg, waterMat);
      w.receiveShadow = true;
      out.add(w);
    }
    return out;
  }

  const waterMat = new THREE.MeshPhongMaterial({ color: 0x3a6584, specular: 0x3c4a52, shininess: 40 });
  waterMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = env.U.time;
    shader.vertexShader = 'varying vec3 vW;\n' + shader.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = 'uniform float uTime;\nvarying vec3 vW;\n' + NOISE_GLSL + '\n' + shader.fragmentShader
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec2 q = vW.xz * 0.35 + vec2(uTime * 0.12, uTime * 0.07);
          float e = 0.15;
          float h0 = noise2(q) + 0.5 * noise2(q * 2.7 - uTime * 0.1);
          float hx = noise2(q + vec2(e, 0.0)) + 0.5 * noise2((q + vec2(e, 0.0)) * 2.7 - uTime * 0.1);
          float hz = noise2(q + vec2(0.0, e)) + 0.5 * noise2((q + vec2(0.0, e)) * 2.7 - uTime * 0.1);
          vec3 wn = normalize(vec3((h0 - hx) * 0.9, 1.0, (h0 - hz) * 0.9));
          normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb *= 0.85 + 0.2 * noise2(vW.xz * 0.05);`);
  };

  // ---------- Straßen und Wege als Bänder knapp über dem Gelände ----------
  function buildRoads(t) {
    const bySurf = [[], [], [], []];
    for (const [w, surf, , pts] of t.d.roads) {
      const dense = [];
      for (let k = 0; k < pts.length - 1; k++) {
        const [x0, z0] = pts[k], [x1, z1] = pts[k + 1];
        const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 2));
        for (let i = 0; i < n; i++) dense.push([x0 + (x1 - x0) * i / n, z0 + (z1 - z0) * i / n]);
      }
      dense.push(pts[pts.length - 1]);
      if (dense.length < 2) continue;
      const lift = surf >= 2 ? 0.05 : 0.07;
      const L = [], R = [];
      for (let k = 0; k < dense.length; k++) {
        const a = dense[Math.max(0, k - 1)], b = dense[Math.min(dense.length - 1, k + 1)];
        let dx = b[0] - a[0], dz = b[1] - a[1];
        const len = Math.hypot(dx, dz) || 1;
        dx /= len; dz /= len;
        const [x, z] = dense[k];
        for (const [side, arr] of [[1, L], [-1, R]]) {
          const px = x - dz * side * w / 2, pz = z + dx * side * w / 2;
          const y = Math.max(heightAt(px, pz) ?? heightAt(x, z) ?? 0, heightAt(x, z) ?? 0);
          arr.push([px, y + lift, pz]);
        }
      }
      const out = bySurf[surf];
      for (let k = 0; k < dense.length - 1; k++) out.push(...L[k], ...R[k], ...L[k + 1], ...R[k], ...R[k + 1], ...L[k + 1]);
    }
    const g = new THREE.Group();
    bySurf.forEach((pos, s) => {
      if (!pos.length) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, env.roadMaterial(ROAD_COLORS[s], s >= 2));
      mesh.receiveShadow = true;
      g.add(mesh);
    });
    return g;
  }

  // ---------- Bäume: Kronen als unregelmäßige Kugeln, nah dazu Laubkarten ----------
  const crownGeo = (() => {
    const g = new THREE.IcosahedronGeometry(1, 1);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const k = 0.8 + 0.35 * Math.abs(Math.sin(p.getX(i) * 5.1 + p.getY(i) * 3.7 + p.getZ(i) * 4.3));
      p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k);
    }
    g.computeVertexNormals();
    return g;
  })();
  const crownLow = (() => {
    const g = new THREE.IcosahedronGeometry(1, 0);
    g.computeVertexNormals();
    return g;
  })();
  const coneGeo = new THREE.ConeGeometry(1, 2, 7).translate(0, 0.1, 0);
  const trunkGeo = new THREE.CylinderGeometry(0.7, 1, 1, 6).translate(0, 0.5, 0);
  const crownMat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
  const barkMat = new THREE.MeshLambertMaterial({ color: TRUNK });
  const leafMat = leafMaterial(leafTexture());
  const ballGeo = new THREE.IcosahedronGeometry(1, 1);
  const mistMat = new THREE.MeshLambertMaterial({ color: 0x6f7f38, flatShading: true });

  function buildTrees(t, fine) {
    const out = new THREE.Group();
    const leafy = t.trees.filter((q) => !q.conifer), pines = t.trees.filter((q) => q.conifer);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color();
    if (leafy.length + t.bushes.length) {
      const crowns = new THREE.InstancedMesh(fine ? crownGeo : crownLow, crownMat, leafy.length + t.bushes.length);
      let k = 0;
      for (const tr of leafy) {
        const f = tr.kind === 'mistel' && fine ? 0.45 : 1;          // Mistelbäume: lichte Krone, Äste sichtbar
        crowns.setMatrixAt(k, m.compose(v.set(tr.x, tr.cy, tr.z), q.identity(), s.set(tr.rad * f, tr.ry * f, tr.rad * f)));
        crowns.setColorAt(k++, c.setHex(KIND_TINT[tr.kind] ?? CROWNS[Math.floor(tr.tint * CROWNS.length)]).multiplyScalar(0.72));
      }
      for (const b of t.bushes) {
        crowns.setMatrixAt(k, m.compose(v.set(b.x, b.g + b.hh * 0.5, b.z), q.identity(), s.set(0.95, b.hh * 0.5, 0.95)));
        crowns.setColorAt(k++, c.setHex(CROWNS[Math.floor(b.tint * CROWNS.length)]).multiplyScalar(0.62));
      }
      crowns.castShadow = crowns.receiveShadow = true;
      crowns.computeBoundingSphere();
      out.add(crowns);
    }
    if (pines.length) {
      const cones = new THREE.InstancedMesh(coneGeo, crownMat, pines.length);
      pines.forEach((tr, k) => {
        // Thuja: schmale Säule bis fast zum Boden
        if (tr.kind === 'thuja') cones.setMatrixAt(k, m.compose(v.set(tr.x, tr.g + tr.top * 0.5, tr.z), q.identity(), s.set(tr.rad, tr.top * 0.55, tr.rad)));
        else cones.setMatrixAt(k, m.compose(v.set(tr.x, tr.cy, tr.z), q.identity(), s.set(tr.rad, tr.hh * 0.5, tr.rad)));
        cones.setColorAt(k, c.setHex(tr.kind === 'thuja' ? 0x3f5a30 : CONIFER[Math.floor(tr.tint * CONIFER.length)]));
      });
      cones.castShadow = cones.receiveShadow = true;
      cones.computeBoundingSphere();
      out.add(cones);
    }
    const mist = fine ? t.trees.filter((q) => q.kind === 'mistel') : [];
    if (mist.length) {
      // Mistelkugeln, fest pro Baum gewürfelt
      const balls = [];
      for (const tr of mist) {
        const rr = makeRng(Math.round(tr.x * 31 + tr.z * 17));
        for (let i = 0, n = 3 + Math.floor(rr() * 4); i < n; i++) {
          const a = rr() * Math.PI * 2, d = tr.rad * (0.3 + rr() * 0.5);
          balls.push([tr.x + Math.cos(a) * d, tr.cy + tr.ry * (rr() * 0.7 - 0.05), tr.z + Math.sin(a) * d, 0.28 + rr() * 0.22]);
        }
      }
      const bm = new THREE.InstancedMesh(ballGeo, mistMat, balls.length);
      balls.forEach(([x, y, z, rr], k) => bm.setMatrixAt(k, m.compose(v.set(x, y, z), q.identity(), s.set(rr, rr * 0.85, rr))));
      bm.castShadow = true;
      bm.computeBoundingSphere();
      out.add(bm);
    }
    if (t.trees.length) {
      const trunks = new THREE.InstancedMesh(trunkGeo, barkMat, t.trees.length);
      t.trees.forEach((tr, k) => {
        const r = 0.12 + tr.top * 0.012, th = tr.bottom + tr.hh * (tr.conifer ? 0.3 : 0.45) + 0.2;
        trunks.setMatrixAt(k, m.compose(v.set(tr.x, tr.g - 0.2, tr.z), q.identity(), s.set(r, th, r)));
      });
      trunks.castShadow = true;
      trunks.computeBoundingSphere();
      out.add(trunks);
    }
    return out;
  }
  // Laubkarten um die Kronen, nur in der Nähe
  function buildCards(t, per) {
    const r = makeRng(t.i * 7 + t.j * 13);
    const list = t.trees.filter((q) => !q.conifer);
    const n = list.length * per + t.bushes.length * Math.ceil(per / 3);
    if (!n) return null;
    const cards = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), leafMat, n);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color(), o = new THREE.Vector3();
    let k = 0;
    const card = (x, y, z, size, tint, light) => {
      e.set(r.range(-1.2, 1.2) + o.y * 0.6, Math.atan2(o.x, o.z) + r.range(-0.9, 0.9), r.range(-3.1, 3.1));
      cards.setMatrixAt(k, m.compose(v.set(x, y, z), q.setFromEuler(e), s.set(size, size, size)));
      cards.setColorAt(k++, c.setHex(tint).multiplyScalar(light));
    };
    for (const tr of list) {
      const tint = KIND_TINT[tr.kind] ?? CROWNS[Math.floor(tr.tint * CROWNS.length)];
      for (let i = 0, nn = tr.kind === 'mistel' ? Math.ceil(per * 0.4) : per; i < nn; i++) {
        const u = r() * 2 - 1, a = r() * Math.PI * 2, rr = 0.75 + 0.3 * r(), sq = Math.sqrt(1 - u * u);
        o.set(Math.cos(a) * sq, u, Math.sin(a) * sq);
        card(tr.x + o.x * tr.rad * rr, tr.cy + o.y * tr.ry * rr, tr.z + o.z * tr.rad * rr, r.range(1.6, 2.6) * Math.min(1.3, 0.6 + tr.rad * 0.2), tint, 0.85 + 0.5 * (o.y * 0.5 + 0.5));
      }
    }
    for (const b of t.bushes) {
      const tint = CROWNS[Math.floor(b.tint * CROWNS.length)];
      for (let i = 0; i < Math.ceil(per / 3); i++) {
        const u = r() * 1.6 - 0.6, a = r() * Math.PI * 2, sq = Math.sqrt(1 - Math.min(1, u * u));
        o.set(Math.cos(a) * sq, u, Math.sin(a) * sq);
        card(b.x + o.x * 0.9, b.g + b.hh * 0.5 + o.y * b.hh * 0.45, b.z + o.z * 0.9, r.range(0.9, 1.4), tint, 0.8 + 0.4 * (o.y * 0.5 + 0.5));
      }
    }
    cards.count = k;
    cards.computeBoundingSphere();
    cards.castShadow = true;
    return cards;
  }

  // ---------- Grenze: leuchtender Vorhang ----------
  const curtainMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
    uniforms: { uTime: env.U.time, uPlayer: env.U.player },
    vertexShader: `attribute float hh; varying float vH; varying vec3 vW;
      void main() { vH = hh; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `uniform float uTime; uniform vec3 uPlayer; varying float vH; varying vec3 vW;
      void main() {
        float d = distance(vW.xz, uPlayer.xz);
        float near = 1.0 - smoothstep(25.0, 140.0, d);
        float stripe = 0.55 + 0.45 * step(0.5, fract((vW.x + vW.z) * 0.25 - uTime * 0.3));
        float a = (1.0 - vH) * (1.0 - vH) * near * stripe * 0.75 + (1.0 - smoothstep(0.0, 0.08, vH)) * near * 0.5;
        gl_FragColor = vec4(mix(vec3(1.0, 0.25, 0.18), vec3(1.0, 0.85, 0.6), vH * 0.6), a);
      }`,
  });
  function buildCurtain(t) {
    const pos = [], hh = [], H = 3.2;
    border.forEach((a, k) => {
      const b = border[(k + 1) % border.length];
      const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
      if (!inTile(t, { x: mx, z: mz })) return;
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3));
      for (let i = 0; i < n; i++) {
        const x0 = a[0] + (b[0] - a[0]) * i / n, z0 = a[1] + (b[1] - a[1]) * i / n;
        const x1 = a[0] + (b[0] - a[0]) * (i + 1) / n, z1 = a[1] + (b[1] - a[1]) * (i + 1) / n;
        const y0 = (heightAt(x0, z0) ?? 0) - 0.3, y1 = (heightAt(x1, z1) ?? 0) - 0.3;
        pos.push(x0, y0, z0, x1, y1, z1, x1, y1 + H, z1, x0, y0, z0, x1, y1 + H, z1, x0, y0 + H, z0);
        hh.push(0, 0, 1, 0, 1, 1);
      }
    });
    if (!pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('hh', new THREE.Float32BufferAttribute(hh, 1));
    const mesh = new THREE.Mesh(g, curtainMat);
    mesh.renderOrder = 5;
    return mesh;
  }

  // ---------- Laden und Zeichnen rund um den Spieler ----------
  const distTo = (t, x, z) => Math.hypot(Math.max(t.x - x, 0, x - t.x - TS), Math.max(t.z - z, 0, z - t.z - TS));
  function update(px, pz, q) {
    const view = q.view, loadR = view + 120;
    // Daten laden: nächste zuerst, höchstens 4 gleichzeitig
    const want = [];
    for (const t of tiles.values()) {
      const d = distTo(t, px, pz);
      t.dist = d;
      if (t.state === 'none' && d < loadR) want.push(t);
      else if (t.state === 'data' && d > loadR + 400) dropData(t);
    }
    want.sort((a, b) => a.dist - b.dist);
    for (const t of want) { if (busy >= 4) break; loadData(t); }
    // Netze bauen oder vergröbern: pro Bild nur eine Kachel, die nächste zuerst
    const lodFor = (d) => (d < q.lod[0] ? 1 : d < q.lod[1] ? 2 : d < q.lod[2] ? 4 : 8);
    let job = null, jobD = Infinity;
    for (const t of tiles.values()) {
      if (t.state !== 'data') continue;
      const d = t.dist;
      if (d > view + 40) { if (t.ground) dropMeshes(t); continue; }
      const need = t.lod !== lodFor(d) || (d < 260 && !t.roads) ||
        (d < q.houses && (!t.houses || (d < q.windows && !t.win))) ||
        (d < q.trees && (!t.trees3 || (d < 160 && !t.fine))) || (q.cards > 0 && d < 100 && !t.cards);
      if (need && d < jobD) { job = t; jobD = d; }
      if (t.houses && d > q.houses + 60) { dispose(t.houses); t.houses = null; }
      if (t.houses && t.win && d > q.windows + 80) { dispose(t.houses); t.houses = null; }
      if (t.trees3 && d > q.trees + 60) { dispose(t.trees3); t.trees3 = null; }
      if (t.cards && d > 140) { dispose(t.cards); t.cards = null; }
      if (t.roads && d > 320) { dispose(t.roads); t.roads = null; }
    }
    if (job) {
      const t = job, d = jobD;
      if (t.lod !== lodFor(d)) {
        dispose(t.ground);
        t.ground = buildGround(t, lodFor(d));
        group.add(t.ground);
        t.lod = lodFor(d);
        if (!t.curtain && t.inside) { t.curtain = buildCurtain(t); if (t.curtain) group.add(t.curtain); }
      } else if (d < 260 && !t.roads) {
        t.roads = buildRoads(t);
        group.add(t.roads);
      } else if (d < q.houses && (!t.houses || (d < q.windows && !t.win))) {
        // Fenster und Türen nur in der Nähe: in der Ferne sieht man sie im Nebel ohnehin nicht
        dispose(t.houses);
        t.houses = new THREE.Group();
        t.win = d < q.windows;
        env.houseMeshes(t.d.houses, t.houses, t.win);
        group.add(t.houses);
        env.changed();
      } else if (d < q.trees && (!t.trees3 || (d < 160 && !t.fine))) {
        dispose(t.trees3);
        t.fine = d < 160 && q.cards > 0;
        t.trees3 = buildTrees(t, t.fine);
        if (!t.fine && d < 160) t.fine = true;          // Leicht: bleibt grob, nicht neu bauen
        group.add(t.trees3);
        env.changed();
      } else if (q.cards > 0 && d < 100 && !t.cards) {
        t.cards = buildCards(t, q.cards) || new THREE.Group();
        group.add(t.cards);
      }
    }
    return !job && !busy;
  }
  /** Kacheln rund um (x, z) laden, z. B. vor dem Start (Startorte brauchen Höhen) */
  async function preload(x, z, r) {
    const list = [...tiles.values()].filter((t) => distTo(t, x, z) < r && t.state === 'none');
    await Promise.all(list.map(loadData));
  }

  return {
    meta, group, inside, borderDist, heightAt, classAt, housesNear, preload, update,
    trunksNear: (x, z) => near(x, z, 'trunks'), blobsNear: (x, z) => near(x, z, 'blobs'),
    isWater: (x, z) => classAt(x, z) === WATER,
    loaded: () => [...tiles.values()].filter((t) => t.state === 'data').length,
  };
}
