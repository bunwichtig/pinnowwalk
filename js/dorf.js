import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { setupTogether } from './together.js';
import { makePaint } from './paint.js';
import { U, MOODS, NOISE_GLSL, installFog, makeSky, makePost, leafTexture, leafMaterial, clumpGeometry, grassMaterial, makeRng } from './look.js';

// Dorfstraße 2 im neuen Look: dieselben Messdaten wie das Diorama (data/dorfstrasse-2.json),
// aber mit weicher Bewegung, Gras und Laub im Wind, Nebel, Himmel und Nachbearbeitung.
const EYE = 1.7;
const WALK = 2.6, RUN = 6, FLY = 10;
const GRAVITY = 20, JUMP = 5;
const DEG = Math.PI / 180;
const $ = (id) => document.getElementById(id);
const isTouch = matchMedia('(pointer: coarse)').matches;
if (isTouch) document.body.classList.add('touch');
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* Speicher gesperrt */ } },
};

const COLORS = {
  trunk: 0x5a4636, wood: 0xb79a78, concrete: 0xc8c6c0,
  walls: { brick: 0xc27a60, plaster: 0xe3d8c2, timber: 0x6f5c4b },
  roofs: { grey: 0x8a8f96, tile: 0xbd6a4c, dark: 0x5d6166, moss: 0x7f7b5e }, roof: 0x8a8f96,
  road: 0x8f8b84, walk: 0xb08878, fence: 0x6b5442, metal: 0x8a9094, shelter: 0x3f8f7a, glass: 0xcfe3e6,
  sign: 0xd8c84a, parcel: 0xd0453a,
  soil: [0x4f7032, 0x7d8a4a, 0x8f7a58, 0xb5afa2], earth: 0x4a3b2f,
  neighbours: [0xf3ede2, 0xe9e2d4, 0xf6f2ea, 0xe2dccf, 0xede3cf, 0xdfe3e2],
  crowns: [0x6f9a4a, 0x7aa552, 0x5e8a40, 0x86ad5a, 0x68944a], bush: [0x5c8640, 0x6a9248, 0x52793a],
};

// ---------- Grafikstufe ----------
const QUALITY = {
  stark: { name: 'Stark', ratio: 2, samples: 4, bloom: true, shadow: 4096, grass: 1, range: 70, leaves: 1 },
  leicht: { name: 'Leicht', ratio: 1.25, samples: 0, bloom: false, shadow: 2048, grass: 0.4, range: 34, leaves: 0.6 },
};
let qKey = store.get('pinnow-dorf-grafik') || (isTouch ? 'leicht' : 'stark');
if (!QUALITY[qKey]) qKey = 'stark';
let Q = QUALITY[qKey];
let moodIx = +(store.get('pinnow-dorf-stimmung') ?? 0) || 0;
if (!MOODS[moodIx]) moodIx = 0;

// ---------- Renderer, Szene, Licht ----------
const renderer = new THREE.WebGLRenderer({ canvas: $('scene'), antialias: false, powerPreference: 'high-performance' });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;        // alles steht still: Schatten nur bei Stimmungswechsel neu
const post = makePost(renderer);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(66, innerWidth / innerHeight, 0.1, 1200);
camera.rotation.order = 'YXZ';
const sky = makeSky();
scene.add(sky);
scene.fog = new THREE.Fog(0xffffff, 0, 300);

const hemi = new THREE.HemisphereLight(0xffffff, 0x888866, 1.2);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 3);
sun.castShadow = true;
sun.shadow.normalBias = 0.04;
sun.shadow.bias = -0.0004;
scene.add(sun, sun.target);

const mat = (color, extra = {}) => new THREE.MeshLambertMaterial({ color, flatShading: true, ...extra });
const add = (mesh) => { mesh.castShadow = mesh.receiveShadow = true; scene.add(mesh); return mesh; };

// Wände und Dächer: etwas Schmutz und Verwitterung, unten zum Boden hin dunkler (wie Kontaktschatten)
function weathered(material, roof = false, foot = false) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = (foot ? 'attribute float above; varying float vAbove;\n' : '') + 'varying vec3 vW;\n' + shader.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vW = (modelMatrix * vec4(transformed, 1.0)).xyz;' + (foot ? ' vAbove = above;' : ''));
    if (foot) shader.fragmentShader = 'varying float vAbove;\n' + shader.fragmentShader;
    shader.fragmentShader = 'varying vec3 vW;\n' + NOISE_GLSL + '\n' + shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      {
        vec2 f = vec2(vW.x + vW.z, vW.y);
        ${roof ? `
        float n = noise2(vW.xz * 0.9) * 0.5 + noise2(vW.xz * 3.7) * 0.3 + noise2(vW.xz * 13.0) * 0.2;
        diffuseColor.rgb *= 0.78 + n * 0.36;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.22, 0.25, 0.13), smoothstep(0.62, 0.8, noise2(vW.xz * 0.35)) * 0.35);` : `
        float streak = noise2(f * vec2(1.7, 0.15)) * 0.6 + noise2(f * vec2(5.0, 0.6)) * 0.4;
        diffuseColor.rgb *= 0.86 + streak * 0.2;
        diffuseColor.rgb *= 0.94 + noise2(f * 9.0) * 0.08;`}
      }`).replace('#include <aomap_fragment>', `#include <aomap_fragment>
      ${foot ? 'reflectedLight.indirectDiffuse *= 0.5 + 0.5 * smoothstep(0.0, 1.4, vAbove); reflectedLight.directDiffuse *= 0.8 + 0.2 * smoothstep(0.0, 0.8, vAbove);' : ''}`);
  };
  material.customProgramCacheKey = () => 'weathered' + roof + foot;
  return material;
}

let M;
const terrainTris = [];
const solids = [];
const tops = new Map();     // Grundriss → höchster Dachpunkt (für Farbbälle)
let groundLevel = 0;
const lampGlow = [];
let grass = null;

async function load() {
  M = await (await fetch('data/dorfstrasse-2.json', { cache: 'no-cache' })).json();
  const ys = M.ground.verts.map((v) => v[1]).sort((a, b) => a - b);
  groundLevel = ys[Math.floor(ys.length / 2)];
  $('title').textContent = $('site-title').textContent = document.title = 'Pinnow · ' + M.title;
  $('site-sub').textContent = M.subtitle;
  if (M.attributionOsm) $('attribution').insertAdjacentText('beforeend', ' · ' + M.attributionOsm);
  $('loading').textContent = 'Baue das Dorf …';
  await new Promise((r) => setTimeout(r, 20));
  buildGround();
  buildHouses();
  buildTrees();
  buildStreet();
  grass = buildGrass();
  applyQuality();
  applyMood();
  $('loading').textContent = '';
  $('btn-start').disabled = false;
  overview();
}

// ---------- Gelände ----------
function buildGround() {
  const { verts, tris, edge, bottom } = M.ground;
  const pos = [], col = [], c = new THREE.Color();
  for (const t of tris) for (const k of t) {
    pos.push(...verts[k]);
    c.setHex(COLORS.soil[M.ground.cls[k]]);
    col.push(c.r, c.g, c.b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  // Boden: Flecken aus Rauschen in mehreren Größen, Erde und Moos dazwischen
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = 'varying vec3 vW;\n' + shader.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = 'varying vec3 vW;\n' + NOISE_GLSL + '\n' + shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      {
        float n = noise2(vW.xz * 0.11) * 0.45 + noise2(vW.xz * 0.6) * 0.3 + noise2(vW.xz * 2.7) * 0.15 + noise2(vW.xz * 11.0) * 0.1;
        diffuseColor.rgb *= 0.72 + n * 0.5;
        float bare = smoothstep(0.62, 0.78, noise2(vW.xz * 0.23 + 7.0) * 0.7 + noise2(vW.xz * 1.9) * 0.3);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.32, 0.26, 0.18) * (0.8 + n * 0.4), bare * 0.45);
      }`);
  };
  const ground = add(new THREE.Mesh(g, m));
  ground.castShadow = false;
  for (const t of tris) terrainTris.push(t.map((k) => verts[k]));
  indexTerrain();

  // Seitenwände des Dioramas
  const w = [];
  for (let k = 0; k < edge; k++) {
    const a = verts[k], b = verts[(k + 1) % edge];
    w.push(...a, ...b, b[0], bottom, b[2], ...a, b[0], bottom, b[2], a[0], bottom, a[2]);
  }
  const wg = new THREE.BufferGeometry();
  wg.setAttribute('position', new THREE.Float32BufferAttribute(w, 3));
  wg.computeVertexNormals();
  add(new THREE.Mesh(wg, mat(COLORS.earth, { side: THREE.DoubleSide })));
}

// ---------- Häuser aus LoD2 ----------
function buildHouses() {
  const buckets = new Map(), aboves = new Map();
  const put = (key, arr, low) => {
    if (!buckets.has(key)) { buckets.set(key, []); aboves.set(key, []); }
    buckets.get(key).push(...arr);
    if (low != null) for (let i = 1; i < arr.length; i += 3) aboves.get(key).push(arr[i] - low);
  };
  let hash = 0;
  for (const b of M.buildings) {
    hash = (hash * 31 + b.foot.length + Math.round(b.foot[0][0] * 7)) >>> 0;
    const nb = COLORS.neighbours[hash % COLORS.neighbours.length];
    let low = Infinity;
    for (let i = 1; i < b.wall.length; i += 3) low = Math.min(low, b.wall[i]);
    put('w' + (b.wallTone ? COLORS.walls[b.wallTone] : nb), b.wall, low);
    put('r' + (b.roofTone ? COLORS.roofs[b.roofTone] : COLORS.roof), b.roof);
    solids.push(b.foot);
    let top = -Infinity;
    for (let i = 1; i < b.roof.length; i += 3) top = Math.max(top, b.roof[i]);
    tops.set(b.foot, top);
  }
  for (const [key, pos] of buckets) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    const roof = key[0] === 'r';
    if (!roof) g.setAttribute('above', new THREE.Float32BufferAttribute(aboves.get(key), 1));
    add(new THREE.Mesh(g, weathered(mat(+key.slice(1), { side: THREE.DoubleSide }), roof, !roof)));
  }
}

// ---------- Bäume und Büsche: Kronen aus vielen Laubkarten um einen dunklen Kern ----------
function buildTrees() {
  const r = makeRng(2);
  const tex = leafTexture();
  const leafMat = leafMaterial(tex);
  const cards = [];      // [matrix, color]
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), c = new THREE.Color(), v = new THREE.Vector3(), s = new THREE.Vector3();
  const card = (x, y, z, size, out, tint, light) => {
    // Karte grob nach außen gedreht, damit die Krone von allen Seiten dicht wirkt
    e.set(r.range(-1.2, 1.2) + out.y * 0.6, Math.atan2(out.x, out.z) + r.range(-0.9, 0.9), r.range(-3.1, 3.1));
    q.setFromEuler(e);
    m.compose(v.set(x, y, z), q, s.set(size, size, size));
    c.setHex(tint).multiplyScalar(light);
    cards.push([m.clone(), c.clone()]);
  };
  // unregelmäßiger, dunkler Kern, damit die Kronen nicht durchsichtig wirken
  const coreGeo = new THREE.IcosahedronGeometry(1, 2);
  const cp = coreGeo.attributes.position;
  for (let i = 0; i < cp.count; i++) { const k = 0.75 + 0.5 * Math.abs(Math.sin(cp.getX(i) * 5.1 + cp.getY(i) * 3.7 + cp.getZ(i) * 4.3)); cp.setXYZ(i, cp.getX(i) * k, cp.getY(i) * k, cp.getZ(i) * k); }
  coreGeo.computeVertexNormals();
  const cores = new THREE.InstancedMesh(coreGeo, new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), M.trees.length + M.bushes.length);
  const trunks = [];
  let ci = 0;
  const out = new THREE.Vector3();
  M.trees.forEach(([x, z, g, bottom, top, rad], i) => {
    const hh = Math.max(1.5, top - bottom);
    const cy = g + bottom + hh * 0.5, ry = hh * 0.55;
    const tint = COLORS.crowns[Math.floor(r() * COLORS.crowns.length)];
    m.compose(v.set(x, cy, z), q.identity(), s.set(rad * 0.52, ry * 0.55, rad * 0.52));
    cores.setMatrixAt(ci, m);
    cores.setColorAt(ci++, c.setHex(tint).multiplyScalar(0.38));
    const n = Math.round(THREE.MathUtils.clamp(rad * rad * hh * 1.3, 60, 700) * Q.leaves);
    for (let k = 0; k < n; k++) {
      // Punkt nahe der Oberfläche eines Ellipsoids, oben dichter
      const u = r() * 2 - 1, a = r() * Math.PI * 2, rr = 0.62 + 0.38 * Math.cbrt(r());
      const sq = Math.sqrt(1 - u * u);
      out.set(Math.cos(a) * sq, u, Math.sin(a) * sq);
      const px = x + out.x * rad * rr, py = cy + out.y * ry * rr, pz = z + out.z * rad * rr;
      const light = 0.85 + 0.55 * (out.y * 0.5 + 0.5) + r.range(-0.1, 0.1);
      card(px, py, pz, r.range(1.3, 2.3) * Math.min(1.2, 0.55 + rad * 0.18), out, tint, light);
    }
    // Stamm bis in die Krone und zwei, drei Äste
    const th = bottom + hh * 0.45, tr = 0.12 + top * 0.012;
    trunks.push(new THREE.CylinderGeometry(tr * 0.7, tr, th, 7).translate(x, g + th / 2 - 0.2, z));
    for (let k = 0; k < 3; k++) {
      const a = r() * Math.PI * 2, len = rad * 0.7;
      const br = new THREE.CylinderGeometry(tr * 0.25, tr * 0.45, len, 5).translate(0, len / 2, 0)
        .rotateZ(0.9 + r() * 0.4).rotateY(a).translate(x, g + th * (0.75 + r() * 0.25), z);
      trunks.push(br);
    }
  });
  M.bushes.forEach(([x, z, g, h], i) => {
    const hh = Math.max(0.7, h), rad = 1.05;
    const tint = COLORS.bush[Math.floor(r() * COLORS.bush.length)];
    const cy = g + hh * 0.5;
    m.compose(v.set(x, cy, z), q.identity(), s.set(rad * 0.55, hh * 0.34, rad * 0.55));
    cores.setMatrixAt(ci, m);
    cores.setColorAt(ci++, c.setHex(tint).multiplyScalar(0.5));
    const n = Math.round((16 + hh * 7) * Q.leaves);
    for (let k = 0; k < n; k++) {
      const u = r() * 1.6 - 0.6, a = r() * Math.PI * 2, sq = Math.sqrt(1 - Math.min(1, u * u));
      out.set(Math.cos(a) * sq, u, Math.sin(a) * sq);
      card(x + out.x * rad * 0.85, cy + out.y * hh * 0.45, z + out.z * rad * 0.85, r.range(0.9, 1.4), out, tint, 0.85 + 0.45 * (out.y * 0.5 + 0.5));
    }
  });
  cores.count = ci;
  console.info('Laubkarten', cards.length);
  add(cores);
  const leaves = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), leafMat, cards.length);
  cards.forEach(([mm, cc], k) => { leaves.setMatrixAt(k, mm); leaves.setColorAt(k, cc); });
  leaves.computeBoundingSphere();
  add(leaves);
  const bark = new THREE.MeshLambertMaterial({ color: COLORS.trunk });
  add(new THREE.Mesh(mergeGeometries(trunks.map((t) => t.toNonIndexed())), bark));
}

// ---------- Gras auf Rasen und Wiese, in 10-m-Feldern ----------
const CHUNK = 10;
function buildGrass() {
  const r = makeRng(5);
  const material = grassMaterial();
  const clumps = [clumpGeometry(r), clumpGeometry(r), clumpGeometry(r)];
  const cellsG = new Map();
  const { verts, tris, cls } = M.ground;
  const PER_M2 = 4.2;          // Büschel je Quadratmeter bei voller Dichte
  for (const t of tris) {
    const k0 = cls[t[0]], k1 = cls[t[1]], k2 = cls[t[2]];
    const wet = [k0, k1, k2].filter((k) => k <= 1).length;
    if (wet < 2) continue;
    const kind = [k0, k1, k2].filter((k) => k === 1).length / 3;
    const [a, b, c] = t.map((k) => verts[k]);
    const area = Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2])) / 2;
    let n = area * PER_M2 * (wet / 3);
    n = Math.floor(n) + (r() < n % 1 ? 1 : 0);
    for (let i = 0; i < n; i++) {
      let u = r(), w = r();
      if (u + w > 1) { u = 1 - u; w = 1 - w; }
      const x = a[0] + (b[0] - a[0]) * u + (c[0] - a[0]) * w;
      const z = a[2] + (b[2] - a[2]) * u + (c[2] - a[2]) * w;
      const y = a[1] + (b[1] - a[1]) * u + (c[1] - a[1]) * w;
      if (onRoad(x, z) || solids.some((f) => inBox(f, x, z) && pointInPoly(x, z, f))) continue;
      const key = Math.floor(x / CHUNK) * 1000 + Math.floor(z / CHUNK);
      if (!cellsG.has(key)) cellsG.set(key, { spots: [], lifts: [], kinds: [], cx: (Math.floor(x / CHUNK) + 0.5) * CHUNK, cz: (Math.floor(z / CHUNK) + 0.5) * CHUNK });
      const ch = cellsG.get(key);
      const size = (kind > 0.5 ? r.range(0.28, 0.6) : r.range(0.16, 0.34)) * (r() < 0.03 ? 1.8 : 1);
      ch.spots.push(x, z, r() * 6.283, size); ch.lifts.push(y - 0.02); ch.kinds.push(kind);
    }
  }
  const chunks = [];
  for (const ch of cellsG.values()) {
    // Reihenfolge mischen, damit jede Teilmenge gleichmäßig verteilt ist (für das Ausdünnen in der Ferne)
    const n = ch.lifts.length;
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      for (let k = 0; k < 4; k++) [ch.spots[i * 4 + k], ch.spots[j * 4 + k]] = [ch.spots[j * 4 + k], ch.spots[i * 4 + k]];
      [ch.lifts[i], ch.lifts[j]] = [ch.lifts[j], ch.lifts[i]];
      [ch.kinds[i], ch.kinds[j]] = [ch.kinds[j], ch.kinds[i]];
    }
    const base = clumps[Math.floor(r() * 3)];
    const g = new THREE.InstancedBufferGeometry();
    g.index = base.index;
    g.attributes.position = base.attributes.position;
    g.attributes.h = base.attributes.h;
    g.setAttribute('spot', new THREE.InstancedBufferAttribute(new Float32Array(ch.spots), 4));
    g.setAttribute('lift', new THREE.InstancedBufferAttribute(new Float32Array(ch.lifts), 1));
    g.setAttribute('kind', new THREE.InstancedBufferAttribute(new Float32Array(ch.kinds), 1));
    g.instanceCount = n;
    const lo = Math.min(...ch.lifts), hi = Math.max(...ch.lifts);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(ch.cx, (lo + hi) / 2 + 0.4, ch.cz), CHUNK * 0.75 + (hi - lo) / 2 + 1);
    const mesh = new THREE.Mesh(g, material);
    mesh.receiveShadow = true;
    scene.add(mesh);
    chunks.push({ mesh, g, n, x: ch.cx, z: ch.cz });
  }
  return {
    material,
    update(px, pz) {
      for (const c of chunks) {
        const d = Math.hypot(c.x - px, c.z - pz) - CHUNK * 0.7;
        c.mesh.visible = d < Q.range;
        const f = d < 15 ? 1 : d < 30 ? 0.55 : d < 50 ? 0.3 : 0.15;
        c.g.instanceCount = Math.floor(c.n * Q.grass * f);
      }
    },
  };
}

// Straßen und Wege: Dreiecke in Felder einsortiert, damit dort kein Gras wächst
const roadCells = new Map();
function indexRoads() {
  for (const d of [M.roads, M.walks]) for (const t of d.tris) {
    const p = t.map((k) => d.verts[k]);
    const xs = p.map((q) => q[0]), zs = p.map((q) => q[2]);
    for (let i = Math.floor(Math.min(...xs) / 4); i <= Math.floor(Math.max(...xs) / 4); i++)
      for (let j = Math.floor(Math.min(...zs) / 4); j <= Math.floor(Math.max(...zs) / 4); j++) {
        const key = i * 10000 + j;
        if (!roadCells.has(key)) roadCells.set(key, []);
        roadCells.get(key).push(p);
      }
  }
}
function inTri(x, z, [a, b, c], pad = 0.35) {
  const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
  const l1 = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d;
  const l2 = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
  const e = pad / Math.max(1, Math.sqrt(Math.abs(d)));
  return l1 >= -e && l2 >= -e && 1 - l1 - l2 >= -e;
}
function onRoad(x, z) {
  const list = roadCells.get(Math.floor(x / 4) * 10000 + Math.floor(z / 4));
  return !!list && list.some((t) => inTri(x, z, t));
}
const boxes = new WeakMap();
function inBox(f, x, z) {
  let b = boxes.get(f);
  if (!b) { const xs = f.map((p) => p[0]), zs = f.map((p) => p[1]); b = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]; boxes.set(f, b); }
  return x >= b[0] && x <= b[1] && z >= b[2] && z <= b[3];
}

// ---------- Straße, Zaun, Laternen, Haltestelle, Terrasse, Balkon, Wäscheleine ----------
function meshFrom(d, color, rough) {
  if (!d || !d.tris.length) return;
  const pos = [];
  for (const t of d.tris) for (const k of t) pos.push(...d.verts[k]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  const m = mat(color, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, flatShading: false });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = 'varying vec3 vW;\n' + shader.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = 'varying vec3 vW;\n' + NOISE_GLSL + '\n' + shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      {
        float n = noise2(vW.xz * 0.4) * 0.4 + noise2(vW.xz * 3.0) * 0.3 + noise2(vW.xz * ${rough ? '25.0' : '14.0'}) * 0.3;
        diffuseColor.rgb *= 0.8 + n * 0.32;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.14, 0.13, 0.12), smoothstep(0.7, 0.85, noise2(vW.xz * 0.5 + 3.0)) * 0.25);
      }`);
  };
  const mesh = new THREE.Mesh(g, m);
  mesh.receiveShadow = true;
  scene.add(mesh);
}

function buildStreet() {
  const o = M.objects;
  indexRoads();
  meshFrom(M.roads, COLORS.road, true);
  meshFrom(M.walks, COLORS.walk, false);

  // Flurstück als dünne rote Linie
  const line = M.parcel.map(([x, z]) => new THREE.Vector3(x, (terrainHeight(x, z) ?? 0) + 0.15, z));
  const dense = [];
  line.forEach((a, k) => {
    const b = line[(k + 1) % line.length], n = Math.ceil(a.distanceTo(b) / 1.5);
    for (let i = 0; i < n; i++) {
      const p = a.clone().lerp(b, i / n);
      p.y = (terrainHeight(p.x, p.z) ?? p.y) + 0.15;
      dense.push(p);
    }
  });
  scene.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(dense), new THREE.LineBasicMaterial({ color: COLORS.parcel, transparent: true, opacity: 0.6 })));

  const parts = { fence: [], metal: [], shelter: [], glass: [], sign: [], wood: [], concrete: [] };
  const box = (kind, w, h, d, x, y, z, yaw = 0, pitch = 0) => {
    const g = new THREE.BoxGeometry(w, h, d);
    if (pitch) g.rotateX(pitch);
    g.rotateY(yaw).translate(x, y, z);
    parts[kind].push(g);
  };
  const cyl = (kind, r, h, x, y, z) => parts[kind].push(new THREE.CylinderGeometry(r, r, h, 8).translate(x, y, z));

  for (const f of o.zaun) {
    for (let k = 0; k + 1 < f.length; k++) {
      const [x0, z0, y0] = f[k], [x1, z1, y1] = f[k + 1];
      const len = Math.hypot(x1 - x0, z1 - z0), yaw = Math.atan2(x1 - x0, z1 - z0);
      const n = Math.max(1, Math.round(len / 0.12));
      for (let i = 0; i < n; i += 2) {
        const t = (i + 0.5) / n;
        box('fence', 0.07, 1.15, 0.02, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t + 0.57, z0 + (z1 - z0) * t, yaw + Math.PI / 2);
      }
      box('fence', 0.05, 0.08, len, (x0 + x1) / 2, (y0 + y1) / 2 + 0.3, (z0 + z1) / 2, yaw);
      box('fence', 0.05, 0.08, len, (x0 + x1) / 2, (y0 + y1) / 2 + 0.9, (z0 + z1) / 2, yaw);
      box('fence', 0.1, 1.25, 0.1, x0, y0 + 0.6, z0);
    }
  }
  // Doppelkopf-Laternen; die Köpfe leuchten abends (Glühen im Nachbearbeiten) und werfen warmes Licht
  const glowMat = new THREE.MeshBasicMaterial({ color: 0x000000, fog: false });
  for (const [x, z, y] of o.laternen) {
    cyl('metal', 0.07, 5.2, x, y + 2.6, z);
    for (const s of [-1, 1]) {
      box('metal', 0.7, 0.05, 0.05, x + s * 0.35, y + 5.15, z);
      parts.metal.push(new THREE.ConeGeometry(0.28, 0.3, 10).translate(x + s * 0.7, y + 4.95, z));
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 6), glowMat);
      bulb.position.set(x + s * 0.7, y + 4.8, z);
      scene.add(bulb);
    }
    const light = new THREE.PointLight(0xffb066, 0, 22, 1.6);
    light.position.set(x, y + 4.6, z);
    scene.add(light);
    lampGlow.push(light);
  }
  lampGlow.material = glowMat;
  for (const [x, z, y, , away] of o.haeuschen) {
    const ca = Math.cos(away), sa = Math.sin(away);
    const at = (lx, lz) => [x + lx * ca + lz * sa, z - lx * sa + lz * ca];
    for (const [lx, lz] of [[-1.6, -0.7], [1.6, -0.7], [-1.6, 0.7], [1.6, 0.7]]) {
      const [px, pz] = at(lx, lz);
      box('shelter', 0.08, 2.3, 0.08, px, y + 1.15, pz, away);
    }
    const [rx, rz] = at(0, 0);
    box('shelter', 3.5, 0.1, 1.7, rx, y + 2.35, rz, away, -0.05);
    const [bx, bz] = at(0, 0.68);
    box('glass', 3.2, 2.0, 0.03, bx, y + 1.15, bz, away);
    for (const s of [-1, 1]) {
      const [sx, sz] = at(s * 1.58, 0);
      box('glass', 0.03, 2.0, 1.3, sx, y + 1.15, sz, away);
    }
    const [bnx, bnz] = at(0, 0.4);
    box('wood', 2.2, 0.06, 0.4, bnx, y + 0.45, bnz, away);
  }
  for (const [x, z, y] of o.haltestellen) {
    cyl('metal', 0.035, 2.6, x, y + 1.3, z);
    parts.sign.push(new THREE.CylinderGeometry(0.22, 0.22, 0.03, 16).rotateX(Math.PI / 2).translate(x, y + 2.45, z));
  }
  if (o.platten) {
    const t = o.platten, ca = Math.cos(t.yaw), sa = Math.sin(t.yaw);
    for (let i = 0; i < Math.floor(t.w / 0.8); i++)
      for (let j = 0; j < Math.floor(t.d / 0.8); j++) {
        const lx = -t.w / 2 + 0.4 + i * 0.8, lz = -t.d / 2 + 0.4 + j * 0.8;
        box('concrete', 0.76, 0.12, 0.76, t.x + lx * ca + lz * sa, t.y + 0.06, t.z - lx * sa + lz * ca, t.yaw);
      }
    decks.push({ x0: t.x - sa * t.d / 2, z0: t.z - ca * t.d / 2, x1: t.x + sa * t.d / 2, z1: t.z + ca * t.d / 2, width: t.w, y: t.y + 0.12, flat: true });
  }
  if (o.balkon) {
    const t = o.balkon, ca = Math.cos(t.yaw), sa = Math.sin(t.yaw);
    const at = (lx, lz) => [t.x + lx * ca + lz * sa, t.z - lx * sa + lz * ca];
    box('fence', t.w, 0.12, t.d, t.x, t.y, t.z, t.yaw);
    const [fx, fz] = at(0, t.d / 2);
    box('fence', t.w, 0.08, 0.06, fx, t.y + 1.0, fz, t.yaw);
    for (let lx = -t.w / 2; lx <= t.w / 2 + 0.01; lx += 0.16) {
      const [px, pz] = at(lx, t.d / 2);
      box('fence', 0.1, 0.95, 0.03, px, t.y + 0.5, pz, t.yaw);
    }
    for (const s of [-1, 1]) {
      const [sx, sz] = at(s * (t.w / 2 - 0.1), 0);
      box('fence', 0.05, 1.0, t.d, sx, t.y + 0.5, sz, t.yaw);
    }
  }
  if (o.waesche) {
    const { a, b, h } = o.waesche;
    const yaw = Math.atan2(b[0] - a[0], b[1] - a[1]);
    for (const [x, z, y] of [a, b]) {
      box('wood', 0.12, h, 0.12, x, y + h / 2, z);
      box('wood', 0.08, 0.1, 1.0, x, y + h - 0.1, z, yaw + Math.PI / 2);
    }
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (const off of [-0.4, -0.13, 0.13, 0.4]) {
      const ox = Math.cos(yaw) * off, oz = -Math.sin(yaw) * off;
      box('metal', 0.015, 0.015, len, (a[0] + b[0]) / 2 + ox, (a[2] + b[2]) / 2 + h - 0.12, (a[1] + b[1]) / 2 + oz, yaw);
    }
  }
  const colors = { fence: COLORS.fence, metal: COLORS.metal, shelter: COLORS.shelter, sign: COLORS.sign, wood: COLORS.wood, concrete: COLORS.concrete };
  for (const [kind, list] of Object.entries(parts)) {
    if (!list.length) continue;
    const g = mergeGeometries(list.map((x) => x.toNonIndexed()));
    if (kind === 'glass') scene.add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: COLORS.glass, transparent: true, opacity: 0.3 })));
    else add(new THREE.Mesh(g, kind === 'fence' || kind === 'wood' ? weathered(mat(colors[kind])) : mat(colors[kind])));
  }
}

// ---------- Stimmung und Grafikstufe ----------
function applyMood() {
  const m = MOODS[moodIx];
  installFog(m, groundLevel);
  scene.traverse((o) => { if (o.material) [].concat(o.material).forEach((x) => (x.needsUpdate = true)); });
  const dir = new THREE.Vector3(...m.sun).normalize();
  U.sun.value.copy(dir);
  sun.position.copy(dir).multiplyScalar(220);
  sun.target.position.set(0, 0, 0);
  sun.color.copy(m.sunColor); sun.intensity = m.sunI;
  hemi.color.copy(m.hemiSky); hemi.groundColor.copy(m.hemiGround); hemi.intensity = m.hemi;
  sky.material.uniforms.zenith.value.copy(m.zenith);
  sky.material.uniforms.horizon.value.copy(m.horizon);
  sky.material.uniforms.sunColor.value.copy(m.sunColor);
  scene.fog.color.copy(m.horizon);
  scene.fog.far = m.see;
  post.final.exposure.value = m.exposure;
  post.final.warm.value = m.warm;
  post.final.lift.value.set(...m.lift);
  post.strength = m.bloom;
  post.bright.cut.value = m.cut;
  for (const l of lampGlow) l.intensity = m.lamps * 40;
  lampGlow.material.color.setRGB(1, 0.7, 0.4).multiplyScalar(m.lamps * 6 + 0.25);
  if (grass) {
    const u = grass.material.uniforms;
    u.sunColor.value.copy(m.sunColor).multiplyScalar(m.sunI * 0.55);
    u.sky.value.copy(m.hemiSky).multiplyScalar(m.hemi * 0.55);
    u.ground.value.copy(m.hemiGround).multiplyScalar(m.hemi * 0.55);
  }
  renderer.shadowMap.needsUpdate = true;
  $('btn-mood').textContent = '☀ ' + m.name;
}

function applyQuality() {
  Q = QUALITY[qKey];
  sun.shadow.mapSize.set(Q.shadow, Q.shadow);
  sun.shadow.map?.dispose(); sun.shadow.map = null;
  Object.assign(sun.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110, near: 20, far: 500 });
  sun.shadow.camera.updateProjectionMatrix();
  renderer.shadowMap.needsUpdate = true;
  resize();
  $('btn-quality').textContent = '◆ ' + Q.name;
}

function resize() {
  const ratio = Math.min(devicePixelRatio, Q.ratio);
  renderer.setPixelRatio(ratio);
  renderer.setSize(innerWidth, innerHeight);
  post.resize(Math.floor(innerWidth * ratio), Math.floor(innerHeight * ratio), Q.samples, Q.bloom);
  baseFov = innerWidth < innerHeight ? 80 : 66;
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}

$('btn-mood').onclick = () => { moodIx = (moodIx + 1) % MOODS.length; store.set('pinnow-dorf-stimmung', moodIx); applyMood(); };
$('btn-quality').onclick = () => {
  const old = Q.leaves;
  qKey = qKey === 'stark' ? 'leicht' : 'stark';
  store.set('pinnow-dorf-grafik', qKey);
  if (QUALITY[qKey].leaves !== old) return location.reload();   // Laubmenge wird beim Laden gebaut
  applyQuality();
};

// ---------- Höhe, Grenzen ----------
const decks = [];
function pointInPoly(x, z, poly) {
  let inside = false;
  for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
    const [xa, za] = poly[a], [xb, zb] = poly[b];
    if ((za > z) !== (zb > z) && x < ((xb - xa) * (z - za)) / (zb - za) + xa) inside = !inside;
  }
  return inside;
}
const CELL = 4, cells = new Map();
function indexTerrain() {
  for (const t of terrainTris) {
    const xs = t.map((p) => p[0]), zs = t.map((p) => p[2]);
    for (let i = Math.floor(Math.min(...xs) / CELL); i <= Math.floor(Math.max(...xs) / CELL); i++)
      for (let j = Math.floor(Math.min(...zs) / CELL); j <= Math.floor(Math.max(...zs) / CELL); j++) {
        const key = i * 10000 + j;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(t);
      }
  }
}
function terrainHeight(x, z) {
  const list = cells.get(Math.floor(x / CELL) * 10000 + Math.floor(z / CELL)) || [];
  for (const [a, b, c] of list) {
    const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
    const l1 = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d;
    const l2 = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
    const l3 = 1 - l1 - l2;
    if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) return l1 * a[1] + l2 * b[1] + l3 * c[1];
  }
  return null;
}
function onDeck(x, z) {
  for (const j of decks) {
    const dx = j.x1 - j.x0, dz = j.z1 - j.z0, L2 = dx * dx + dz * dz;
    const t = ((x - j.x0) * dx + (z - j.z0) * dz) / L2;
    if (t < 0 || t > 1) continue;
    if (Math.hypot(x - (j.x0 + t * dx), z - (j.z0 + t * dz)) < j.width / 2) return j.y;
  }
  return null;
}
function groundAt(x, z) {
  const d = onDeck(x, z);
  return d != null ? d : terrainHeight(x, z);
}
function walkable(x, z) {
  if (onDeck(x, z) != null) return true;
  if (!pointInPoly(x, z, M.area)) return false;
  if (terrainHeight(x, z) == null) return false;
  return !solids.some((f) => inBox(f, x, z) && pointInPoly(x, z, f));
}

// ---------- Spieler: weiche Bewegung ----------
// Geschwindigkeit baut sich auf und klingt aus, der Blick folgt der Maus mit leichter Trägheit,
// Kopfwippen und leichtes Schwanken je Schritt, Stufen werden weich ausgeglichen, beim Rennen etwas weiteres Sichtfeld.
const player = { pos: new THREE.Vector3(), vel: new THREE.Vector2(), vy: 0, yaw: 0, pitch: 0, fly: false, onGround: true, eye: 0 };
const look = { yaw: 0, pitch: 0 };
let bob = 0, bobAmp = 0, baseFov = 66, fovNow = 66;
const keys = new Set();
const joy = { x: 0, y: 0 };
const damp = THREE.MathUtils.damp;

function goHome() {
  const p = M.objects.platten;
  teleport(p.x, p.z, p.yaw + Math.PI, -6 * DEG);
}
function overview() {
  player.fly = true;
  $('btn-fly').classList.add('on');
  const yaw = 0.75;
  player.pos.set(Math.sin(yaw) * 70, 55, Math.cos(yaw) * 70);
  setView(yaw, -0.55);
}
function setView(yaw, pitch) { player.yaw = look.yaw = yaw; player.pitch = look.pitch = pitch; }
function teleport(x, z, yaw, pitch) {
  player.pos.set(x, (groundAt(x, z) ?? 0) + EYE, z);
  player.eye = player.pos.y;
  player.vel.set(0, 0); player.vy = 0;
  player.fly = false; $('btn-fly').classList.remove('on');
  setView(yaw, pitch);
}

addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  keys.add(e.code);
  if (e.code === 'KeyF') toggleFly();
  if (e.code === 'KeyH') goHome();
  if (e.code === 'KeyU') overview();
  if (e.code === 'KeyL') $('btn-mood').click();
  if (e.code === 'KeyG') $('btn-quality').click();
  if (e.code === 'KeyR') randomSpot();
  if (e.code === 'KeyE') fire();
  if (e.code === 'Space' && !player.fly && player.onGround) { player.vy = JUMP; player.onGround = false; }
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

function toggleFly() {
  player.fly = !player.fly;
  $('btn-fly').classList.toggle('on', player.fly);
  if (!player.fly) {
    if (groundAt(player.pos.x, player.pos.z) == null || !walkable(player.pos.x, player.pos.z)) goHome();
    player.vy = 0;
    player.eye = player.pos.y;
  }
}

const canvas = renderer.domElement;
let locked = false;
document.addEventListener('pointerlockchange', () => (locked = document.pointerLockElement === canvas));
document.addEventListener('mousemove', (e) => { if (locked) turn(e.movementX * 0.0022, e.movementY * 0.0022); });
function turn(dx, dy) {
  look.yaw -= dx;
  look.pitch = THREE.MathUtils.clamp(look.pitch - dy, -1.5, 1.5);
}
canvas.addEventListener('click', () => { if (!isTouch && !locked) canvas.requestPointerLock(); });
canvas.addEventListener('mousedown', (e) => { if (locked && e.button === 0) fire(); });

// Touch: linke Seite = gehen (wenig schieben = gehen, ganz = rennen), rechte Seite = umsehen
const touches = new Map();
canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') return;
  touches.set(e.pointerId, { left: e.clientX < innerWidth * 0.4, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY });
});
canvas.addEventListener('pointermove', (e) => {
  const t = touches.get(e.pointerId);
  if (!t) return;
  if (t.left) {
    joy.x = THREE.MathUtils.clamp((e.clientX - t.x0) / 55, -1, 1);
    joy.y = THREE.MathUtils.clamp((e.clientY - t.y0) / 55, -1, 1);
    $('stick').style.transform = `translate(${joy.x * 35}px, ${joy.y * 35}px)`;
  } else turn((e.clientX - t.x) * 0.0055, (e.clientY - t.y) * 0.0055);
  t.x = e.clientX; t.y = e.clientY;
});
const endTouch = (e) => {
  const t = touches.get(e.pointerId);
  if (!t) return;
  touches.delete(e.pointerId);
  if (t.left) { joy.x = joy.y = 0; $('stick').style.transform = ''; }
};
canvas.addEventListener('pointerup', endTouch);
canvas.addEventListener('pointercancel', endTouch);

const fwd = new THREE.Vector3(), right = new THREE.Vector3();
function update(dt) {
  // Blick: weich nachziehen (auf dem Handy etwas direkter)
  const k = isTouch ? 30 : 22;
  player.yaw = damp(player.yaw, look.yaw, k, dt);
  player.pitch = damp(player.pitch, look.pitch, k, dt);

  let mx = dead ? 0 : joy.x, mz = dead ? 0 : -joy.y;
  if (!dead && (keys.has('KeyW') || keys.has('ArrowUp'))) mz += 1;
  if (!dead && (keys.has('KeyS') || keys.has('ArrowDown'))) mz -= 1;
  if (!dead && (keys.has('KeyA') || keys.has('ArrowLeft'))) mx -= 1;
  if (!dead && (keys.has('KeyD') || keys.has('ArrowRight'))) mx += 1;
  const push = Math.min(1, Math.hypot(mx, mz));
  const fast = keys.has('ShiftLeft') || keys.has('ShiftRight') || (isTouch && Math.hypot(joy.x, joy.y) > 0.92);
  const speed = player.fly ? FLY * (fast ? 3 : 1) : fast ? RUN : WALK;
  const len = Math.hypot(mx, mz);
  if (len > 0) { mx /= len; mz /= len; }
  fwd.set(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
  right.set(-fwd.z, 0, fwd.x);
  const tx = (fwd.x * mz + right.x * mx) * speed * push, tz = (fwd.z * mz + right.z * mx) * speed * push;
  // anfahren schneller als ausrollen, in der Luft träger
  const grip = player.fly ? 4 : !player.onGround ? 2 : push > 0 ? 9 : 11;
  player.vel.x = damp(player.vel.x, tx, grip, dt);
  player.vel.y = damp(player.vel.y, tz, grip, dt);
  const dx = player.vel.x * dt, dz = player.vel.y * dt;
  const p = player.pos;
  let moved = 0;
  if (player.fly) {
    p.x += dx; p.z += dz;
    if (keys.has('Space')) p.y += speed * dt;
    if (keys.has('KeyC')) p.y -= speed * dt;
    const g = groundAt(p.x, p.z);
    if (g != null) p.y = Math.max(p.y, g + 0.5);
    player.eye = p.y;
  } else {
    const ox = p.x, oz = p.z;
    if (walkable(p.x + dx, p.z + dz)) { p.x += dx; p.z += dz; }
    else if (walkable(p.x + dx, p.z)) { p.x += dx; player.vel.y *= 0.5; }
    else if (walkable(p.x, p.z + dz)) { p.z += dz; player.vel.x *= 0.5; }
    else player.vel.set(0, 0);
    moved = Math.hypot(p.x - ox, p.z - oz);
    const g = groundAt(p.x, p.z) ?? p.y - EYE;
    player.vy -= GRAVITY * dt;
    p.y += player.vy * dt;
    if (p.y <= g + EYE) { p.y = g + EYE; player.vy = 0; player.onGround = true; }
    // Stufen und Hangkanten weich ausgleichen, Sprünge direkt
    player.eye = player.onGround && Math.abs(player.eye - p.y) < 0.6 ? damp(player.eye, p.y, 14, dt) : p.y;
  }
  // Schritte: Kopf wippt bei jedem Schritt, schwankt leicht zur Seite
  const sp = dt ? moved / dt : 0;
  bob += moved * Math.PI / (sp > 4 ? 2.1 : 1.45);
  bobAmp = damp(bobAmp, player.onGround && !player.fly ? Math.min(1.2, sp / 4.2) : 0, 8, dt);
  const sway = Math.sin(bob) * 0.022 * bobAmp;
  camera.position.set(p.x + right.x * sway, player.eye - Math.abs(Math.sin(bob)) * 0.055 * bobAmp, p.z + right.z * sway);
  camera.rotation.set(player.pitch + Math.sin(bob * 2) * 0.004 * bobAmp, player.yaw, -sway * 0.2);
  fovNow = damp(fovNow, baseFov + (sp > 4.5 ? 5 : 0), 4, dt);
  if (Math.abs(camera.fov - fovNow) > 0.01) { camera.fov = fovNow; camera.updateProjectionMatrix(); }
  sky.position.copy(camera.position);
  U.player.value.set(p.x, player.fly ? p.y + 100 : p.y, p.z);
  const heading = ((-player.yaw / DEG) % 360 + 360) % 360;
  $('pos').textContent = `${(p.y - EYE + M.base).toFixed(1)} m ü. NHN · Blick ${Math.round(heading)}°`;
}

// ---------- Übersichtskarte ----------
const mini = $('minimap');
let mctx = mini.getContext('2d');
let mapView = null;
function drawMinimap() {
  const s = mini.width;
  if (!mapView) {
    const xs = M.area.map((p) => p[0]), zs = M.area.map((p) => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
    const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) * 1.15;
    mapView = { cx, cz, k: s / span };
  }
  const { cx, cz, k } = mapView;
  const tx = (x) => s / 2 + (x - cx) * k, tz = (z) => s / 2 + (z - cz) * k;
  if (!mapView.bg) {
    const real = mctx;
    mapView.bg = document.createElement('canvas');
    mapView.bg.width = mapView.bg.height = s;
    mctx = mapView.bg.getContext('2d');
    mctx.fillStyle = '#eef0f2'; mctx.fillRect(0, 0, s, s);
    const poly = (pts, fill, stroke) => {
      mctx.beginPath();
      pts.forEach(([x, z], i) => (i ? mctx.lineTo(tx(x), tz(z)) : mctx.moveTo(tx(x), tz(z))));
      mctx.closePath();
      if (fill) { mctx.fillStyle = fill; mctx.fill(); }
      if (stroke) { mctx.strokeStyle = stroke; mctx.stroke(); }
    };
    poly(M.area, '#dfe6cf');
    for (const [d, c] of [[M.roads, '#aaa69e'], [M.walks, '#c9a294']]) {
      mctx.fillStyle = c;
      for (const t of d.tris) {
        mctx.beginPath();
        t.forEach((kk, i) => { const v = d.verts[kk]; i ? mctx.lineTo(tx(v[0]), tz(v[2])) : mctx.moveTo(tx(v[0]), tz(v[2])); });
        mctx.fill();
      }
    }
    mctx.lineWidth = 1;
    poly(M.parcel, null, '#d0453a');
    M.buildings.forEach((b) => poly(b.foot, '#ffffff', '#666'));
    mctx = real;
  }
  mctx.drawImage(mapView.bg, 0, 0);
  for (const d of together.dots()) {
    mctx.fillStyle = d.color; mctx.strokeStyle = '#222'; mctx.lineWidth = 1;
    mctx.beginPath(); mctx.arc(tx(d.x), tz(d.z), 4.5, 0, 7); mctx.fill(); mctx.stroke();
  }
  mctx.lineWidth = 1.5;
  mctx.save();
  mctx.translate(tx(player.pos.x), tz(player.pos.z));
  mctx.rotate(-player.yaw);
  mctx.fillStyle = '#222';
  mctx.beginPath(); mctx.moveTo(0, -7); mctx.lineTo(4.5, 5); mctx.lineTo(0, 2.5); mctx.lineTo(-4.5, 5); mctx.closePath();
  mctx.fill();
  mctx.restore();
}
mini.addEventListener('click', (e) => {
  if (!mapView) return;
  const r = mini.getBoundingClientRect();
  const x = mapView.cx + ((e.clientX - r.left) / r.width * mini.width - mini.width / 2) / mapView.k;
  const z = mapView.cz + ((e.clientY - r.top) / r.height * mini.width - mini.width / 2) / mapView.k;
  if (player.fly) player.pos.set(x, player.pos.y, z);
  else if (walkable(x, z)) teleport(x, z, player.yaw, player.pitch);
});

$('btn-fly').onclick = toggleFly;
$('btn-home').onclick = goHome;
$('btn-overview').onclick = overview;
$('btn-help').onclick = () => { together.view(); $('start').classList.remove('hidden'); document.exitPointerLock?.(); };
$('btn-start').onclick = () => enterWorld();
addEventListener('resize', resize);

const lastG = new THREE.Vector3();
const moved2 = (p) => { if (p.distanceTo(lastG) < 8) return false; lastG.copy(p); return true; };
const clock = new THREE.Clock();
let frame = 0;
renderer.setAnimationLoop(() => {
  if (!grass) return;
  const dt = Math.min(clock.getDelta(), 0.05);
  U.time.value = clock.elapsedTime;
  update(dt);
  together.update(dt, performance.now());
  paint.update(dt, bob, together.targets(), (id) => together.hit(id));
  $('cross').classList.toggle('hidden', !$('start').classList.contains('hidden'));
  scene.fog.near = clock.elapsedTime * 0.6;         // Wind im Nebel
  if (grass && (frame % 4 === 0 || moved2(player.pos))) grass.update(player.pos.x, player.pos.z);
  renderer.setRenderTarget(post.target);
  renderer.render(scene, camera);
  post.render(clock.elapsedTime);
  if (frame++ % 3 === 0) drawMinimap();
});

// ---------- Zufallsort, Farbstock, Treffer ----------
function randomSpot() {
  if (!M) return;
  const xs = M.area.map((p) => p[0]), zs = M.area.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  for (let i = 0; i < 400; i++) {
    const x = x0 + Math.random() * (x1 - x0), z = z0 + Math.random() * (z1 - z0);
    // nicht direkt am Rand des Dioramas
    if (walkable(x, z) && walkable(x + 3, z) && walkable(x - 3, z) && walkable(x, z + 3) && walkable(x, z - 3)) {
      teleport(x, z, Math.random() * Math.PI * 2, -3 * DEG);
      return;
    }
  }
}
function blocked(x, y, z) {
  for (const f of solids) if (inBox(f, x, z) && y < tops.get(f) && pointInPoly(x, z, f)) return true;
  return false;
}
const paint = makePaint({ scene, camera, groundAt, blocked });
let dead = false, lastShot = 0;
function fire() {
  if (dead || !M || !$('start').classList.contains('hidden')) return;
  const now = performance.now();
  if (now - lastShot < 220) return;
  lastShot = now;
  const s = paint.shoot();
  together.shot(s.o, s.v);
}
function feed(text) {
  const el = document.createElement('div');
  el.textContent = text;
  $('feed').prepend(el);
  setTimeout(() => el.classList.add('out'), 3500);
  setTimeout(() => el.remove(), 4200);
}
function killedBy(byName) {
  dead = true;
  $('hit').classList.remove('hidden');
  $('hit-text').textContent = `Getroffen von ${byName}!`;
  setTimeout(() => { dead = false; $('hit').classList.add('hidden'); randomSpot(); }, 2500);
}
$('btn-random-spot').onclick = randomSpot;
$('btn-fire').addEventListener('pointerdown', (e) => { e.preventDefault(); fire(); });

// Startpunkte für den gemeinsamen Spaziergang; jede Person steht ein Stück neben der vorigen
function spawnAt(kind, slot) {
  const o = M.objects;
  let x, z, yaw;
  if (kind === 'strasse') { x = 5; z = 15; yaw = 2.6; }
  else if (kind === 'haltestelle') { const [hx, hz] = o.haltestellen[0]; x = hx + 1.5; z = hz + 1.5; yaw = 2.6; }
  else { x = o.platten.x; z = o.platten.z; yaw = o.platten.yaw + Math.PI; }
  const side = (slot % 2 ? 1 : -1) * Math.ceil(slot / 2) * 1.4;
  const sx = x + Math.cos(yaw) * side, sz = z - Math.sin(yaw) * side;
  if (walkable(sx, sz)) teleport(sx, sz, yaw, -4 * DEG); else teleport(x, z, yaw, -4 * DEG);
}
function enterWorld() { $('start').classList.add('hidden'); if (!isTouch) canvas.requestPointerLock?.()?.catch?.(() => {}); }

const together = setupTogether({
  scene,
  me: () => ({ x: player.pos.x, y: player.pos.y - EYE, z: player.pos.z, yaw: player.yaw, fly: player.fly }),
  getMood: () => moodIx,
  setMood: (i) => { if (MOODS[i] && i !== moodIx) { moodIx = i; store.set('pinnow-dorf-stimmung', i); applyMood(); } },
  start: (spawn, slot) => { if (spawn && M) spawnAt(spawn, slot); enterWorld(); },
  onShot: (o, v) => paint.fire(o, v),
  onKilled: (by, target, byName, targetName, meHit) => {
    feed(`${byName} hat ${targetName} getroffen`);
    if (meHit) killedBy(byName);
  },
  teleport: (x, z, yaw) => { if (walkable(x, z)) teleport(x, z, yaw, 0); else if (walkable(x - 2.4, z - 2.4)) teleport(x - 2.4, z - 2.4, yaw, 0); },
});
$('btn-together').onclick = () => { together.view(); $('start').classList.remove('hidden'); document.exitPointerLock?.(); };

window.pinnow = { tg: together, look, fire, randomSpot, player, teleport, goHome, overview, groundAt, setMood: (i) => { moodIx = i; applyMood(); }, renderer };

load().catch((err) => {
  console.error(err);
  $('loading').textContent = 'Fehler beim Laden: ' + err.message;
});
