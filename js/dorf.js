import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { setupGame, HP, TEAMS } from './together.js';
import { makePaint, makePaintMap } from './paint.js';
import { makeAvatar } from './avatar.js';
import { sfx } from './audio.js';
import { makeGemeinde, WATER } from './gemeinde.js';
import * as GRASS_C from './gemeinde.js';
import { U, MOODS, NOISE_GLSL, installFog, makeSky, makePost, leafTexture, leafMaterial, clumpGeometry, grassMaterial, makeRng } from './look.js';

// Dorfstraße 2 im neuen Look: dieselben Messdaten wie das Diorama (data/dorfstrasse-2.json),
// aber mit weicher Bewegung, Gras und Laub im Wind, Nebel, Himmel und Nachbearbeitung.
const EYE = 1.7, CROUCH_EYE = 1.12;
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
  // view/houses/trees: wie weit die Gemeinde rundherum gezeichnet wird (m); cards: Laubkarten je Baum in der Nähe
  stark: { name: 'Stark', ratio: 2, samples: 4, bloom: true, shadow: 4096, grass: 1, range: 70, leaves: 1, view: 620, houses: 420, trees: 460, cards: 34, windows: 200, lod: [90, 200, 380] },
  leicht: { name: 'Leicht', ratio: 1.25, samples: 0, bloom: false, shadow: 2048, grass: 0.4, range: 34, leaves: 0.6, view: 320, houses: 210, trees: 230, cards: 0, windows: 90, lod: [60, 140, 240] },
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
const camera = new THREE.PerspectiveCamera(66, innerWidth / innerHeight, 0.1, 2500);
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

let M, W = null, FOTO = null;   // FOTO: Angaben nach den Straßenfotos (data/strassenfotos.json)          // W: die ganze Gemeinde (js/gemeinde.js), M: die feine Mitte um die Dorfstraße 2
const terrainTris = [];
const solids = [];
const tops = new Map();     // Grundriss → höchster Dachpunkt
const houses = [];          // Grundriss, Dachdreiecke (zum Draufstehen und für Farbe)
const trunkCols = [], blobs = [], shelters = [];   // Stämme, Kronen/Hecken (Deckung), Wartehäuschen
let groundLevel = 0;
const lampGlow = [];
const paintMap = makePaintMap(240, 600);   // Farbe am Boden, damit sich das Gras einfärbt
let grass = null;

async function load() {
  M = await (await fetch('data/dorfstrasse-2.json', { cache: 'no-cache' })).json();
  try {
    FOTO = await (await fetch('data/strassenfotos.json', { cache: 'no-cache' })).json();
    const s = FOTO.source;
    $('attribution').insertAdjacentHTML('beforeend', ` · Dorfstraße nach Fotos von „${s.photographer}“ (<a href="${s.collection}" target="_blank" rel="noopener">${s.name}</a>, <a href="${s.licenseUrl}" target="_blank" rel="noopener">${s.license}</a>)`);
  } catch (err) {
    console.warn('Straßenfotos nicht geladen', err);
    FOTO = null;
  }
  const ys = M.ground.verts.map((v) => v[1]).sort((a, b) => a - b);
  groundLevel = ys[Math.floor(ys.length / 2)];
  $('title').textContent = 'Farbball Pinnow';
  if (M.attributionOsm) $('attribution').insertAdjacentText('beforeend', ' · ' + M.attributionOsm);
  $('loading').textContent = 'Baue das Dorf …';
  await new Promise((r) => setTimeout(r, 20));
  try {
    W = await makeGemeinde({ scene, U, groundMaterial: groundMaterial(), roadMaterial, houseEntries, treeKind, changed: () => { renderer.shadowMap.needsUpdate = true; },
      houseMeshes: (list, parent, win) => { buildHouses(list, parent); if (win) buildWindows(list, parent); } });
    $('loading').textContent = 'Lade die Gemeinde …';
    await W.preload(0, 0, 420);          // Startorte im Dorf brauchen die Höhen rundherum
    $('attribution').insertAdjacentText('beforeend', ' · Gemeindegrenze: OpenStreetMap');
  } catch (err) {
    console.warn('Gemeinde nicht geladen, nur die Mitte', err);
    W = null;
  }
  $('loading').textContent = 'Baue das Dorf …';
  buildGround();
  houses.push(...buildHouses(M.buildings, scene));
  for (const h of houses) solids.push(h.foot);
  buildWindows(M.buildings, scene);
  buildTrees();
  buildStreet();
  buildPhotoExtras();
  grass = buildGrass();
  applyQuality();
  applyMood();
  if (W) {
    // Gemeinde einmal rund um die Mitte aufbauen, bevor es losgeht
    for (let i = 0; i < 400 && !W.update(0, 0, Q); i++) if (i % 8 === 7) await new Promise((r) => setTimeout(r, 0));
  }
  $('loading').textContent = '';
  $('btn-start').disabled = false;
  goHome();          // Fliegen ist zu Beginn aus: man steht auf der Terrasse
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
  const ground = add(new THREE.Mesh(g, groundMaterial()));
  ground.castShadow = false;
  for (const t of tris) terrainTris.push(t.map((k) => verts[k]));
  indexTerrain();
  if (W) return;           // rundherum geht die Gemeinde weiter: keine Seitenwände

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

// Boden: Flecken aus Rauschen in mehreren Größen, Erde und Moos dazwischen
let groundMat = null;
function groundMaterial() {
  if (groundMat) return groundMat;
  const m = groundMat = new THREE.MeshLambertMaterial({ vertexColors: true });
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
  return m;
}

// ---------- Häuser aus LoD2 ----------
/** Kollisionsdaten der Häuser: Grundriss, höchster Dachpunkt, Dachdreiecke */
function houseEntries(list) {
  return list.map((b) => {
    let top = -Infinity;
    for (let i = 1; i < b.roof.length; i += 3) top = Math.max(top, b.roof[i]);
    const rt = [];
    for (let i = 0; i < b.roof.length; i += 9) rt.push([[b.roof[i], b.roof[i + 1], b.roof[i + 2]], [b.roof[i + 3], b.roof[i + 4], b.roof[i + 5]], [b.roof[i + 6], b.roof[i + 7], b.roof[i + 8]]]);
    const rxs = rt.flat().map((v) => v[0]), rzs = rt.flat().map((v) => v[2]);
    return { foot: b.foot, top, roof: rt, rb: [Math.min(...rxs), Math.max(...rxs), Math.min(...rzs), Math.max(...rzs)] };
  });
}
const houseMats = new Map();
/** Angaben zu einem Haus nach den Straßenfotos, oder undefined */
const photoHouse = (b) => FOTO?.houses[b.id];
/** Farbe aus einem Namen (brick, tile …) oder '#rrggbb' */
const toneColor = (v, table, fallback) => (v == null ? fallback : v[0] === '#' ? parseInt(v.slice(1), 16) : table[v] ?? fallback);
/** nächster Punkt der fotografierten Straße zu (x, z) samt Abstand */
function nearStreet(x, z) {
  let best = null;
  const st = FOTO?.street || [];
  for (let k = 0; k + 1 < st.length; k++) {
    const [ax, az] = st[k], [bx, bz] = st[k + 1];
    const ex = bx - ax, ez = bz - az, L2 = ex * ex + ez * ez || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / L2));
    const px = ax + ex * t, pz = az + ez * t, d = Math.hypot(x - px, z - pz);
    if (!best || d < best.d) best = { x: px, z: pz, d };
  }
  return best;
}
function buildHouses(list, parent) {
  const buckets = new Map(), aboves = new Map();
  const put = (key, arr, low) => {
    if (!buckets.has(key)) { buckets.set(key, []); aboves.set(key, []); }
    buckets.get(key).push(...arr);
    if (low != null) for (let i = 1; i < arr.length; i += 3) aboves.get(key).push(arr[i] - low);
  };
  let hash = 0;
  for (const b of list) {
    hash = (hash * 31 + b.foot.length + Math.round(b.foot[0][0] * 7)) >>> 0;
    const nb = COLORS.neighbours[hash % COLORS.neighbours.length];
    let low = Infinity;
    for (let i = 1; i < b.wall.length; i += 3) low = Math.min(low, b.wall[i]);
    const ph = photoHouse(b);
    put('w' + (ph ? toneColor(ph.wall, COLORS.walls, nb) : b.wallTone ? COLORS.walls[b.wallTone] : nb), b.wall, low);
    put('r' + (ph ? toneColor(ph.roof, COLORS.roofs, COLORS.roof) : b.roofTone ? COLORS.roofs[b.roofTone] : COLORS.roof), b.roof);
  }
  for (const [key, pos] of buckets) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    const roof = key[0] === 'r';
    if (!roof) g.setAttribute('above', new THREE.Float32BufferAttribute(aboves.get(key), 1));
    if (!houseMats.has(key)) houseMats.set(key, weathered(mat(+key.slice(1), { side: THREE.DoubleSide }), roof, !roof));
    const mesh = new THREE.Mesh(g, houseMats.get(key));
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
  }
  return houseEntries(list);
}

// ---------- Fenster und Türen ----------
// Nach den Fotos aus Pinnow: wenige Fenster in unterschiedlicher Größe, nicht im Raster. Klinkerhäuser mit
// dunkelbraunen Rahmen und Stichbogen, Putzhäuser meist weiße Rahmen. Giebelfenster, eine Haustür je Wohnhaus.
// Wo ein Nachbarhaus anschließt, bleibt die Wand zu. Abends brennt in manchen Fenstern Licht.
const WIN = { brown: 0x3e2c22, white: 0xeeebe4, glass: 0x3b4b56, sill: 0x9d978d, arch: 0x9e5844, door: [0x4a3426, 0x5b3a2a, 0x2f4a3c, 0x6b6f72] };
const litWindows = new THREE.MeshLambertMaterial({ color: 0x3b4b56, emissive: 0x000000, flatShading: true });
let winMats = null;
function buildWindows(list, parent) {
  // feste Teile; dazu Farbteile 'c<rrggbb>' (Gauben, Platten, Fachwerk in Haus- oder Dachfarbe)
  const parts = { brown: [], white: [], glass: [], lit: [], sill: [], arch: [], beam: [], door0: [], door1: [], door2: [], door3: [] };
  const P = new THREE.Vector3();
  // Quader an einer Wand: s = entlang der Wand, y = Höhe (Mitte), d = Abstand vor der Wand (Mitte)
  const box = (key, wall, s, y, d, w, h, t) => {
    const { ax, az, ux, uz, nx, nz } = wall;
    const c = [];
    for (const sz of [-1, 1]) for (const sy of [-1, 1]) for (const sx of [-1, 1]) {
      const a = s + sx * w / 2, b = d + sz * t / 2;
      c.push([ax + ux * a + nx * b, y + sy * h / 2, az + uz * a + nz * b]);
    }
    const q = (i, j, k, l) => [c[i], c[j], c[k], c[i], c[k], c[l]];
    const tri = [...q(4, 5, 7, 6), ...q(1, 0, 2, 3), ...q(0, 4, 6, 2), ...q(5, 1, 3, 7), ...q(2, 6, 7, 3), ...q(0, 1, 5, 4)];
    const out = parts[key] || (parts[key] = []);
    for (const v of tri) out.push(...v);
  };
  // schräger Balken an einer Wand von (s0, y0) nach (s1, y1)
  const beam = (key, wall, s0, y0, s1, y1, d, w) => {
    const { ax, az, ux, uz, nx, nz } = wall, len = Math.hypot(s1 - s0, y1 - y0);
    const ts = (s1 - s0) / len, ty = (y1 - y0) / len, os = -ty * w / 2, oy = ts * w / 2;
    const P = (sv, yv, dv) => [ax + ux * sv + nx * dv, yv, az + uz * sv + nz * dv];
    const a = P(s0 + os, y0 + oy, d), b = P(s1 + os, y1 + oy, d), c = P(s1 - os, y1 - oy, d), e = P(s0 - os, y0 - oy, d);
    const out = parts[key] || (parts[key] = []);
    for (const v of [a, b, c, a, c, e]) out.push(...v);
  };
  const hex = (n) => 'c' + n.toString(16).padStart(6, '0');
  const feet = list.map((b) => b.foot);
  const blocked = (b, x, z) => feet.some((f) => f !== b.foot && pointInPoly(x, z, f));

  for (const b of list) {
    let seed = 0;
    for (const ch of b.id) seed = (seed * 33 + ch.charCodeAt(0)) >>> 0;
    const r = makeRng(seed);
    const f = b.foot, n = f.length;
    let low = Infinity, eave = Infinity, area = 0;
    for (let i = 1; i < b.wall.length; i += 3) low = Math.min(low, b.wall[i]);
    for (let i = 1; i < b.roof.length; i += 3) eave = Math.min(eave, b.roof[i]);
    for (let i = 0; i < n; i++) area += f[i][0] * f[(i + 1) % n][1] - f[(i + 1) % n][0] * f[i][1];
    area = Math.abs(area) / 2;
    const wallH = eave - low;
    if (wallH < 1.9 || area < 8) continue;
    const shed = area < 30 || wallH < 2.4;
    const ph = photoHouse(b);              // Angaben nach den Straßenfotos (sonst Regeln)
    const brick = ph ? ph.wall === 'brick' : b.wallTone === 'brick', timber = !ph && b.wallTone === 'timber';
    const frame = ph?.frame ? (ph.frame === 'white' ? 'white' : 'brown') : brick || timber || r() < 0.35 ? 'brown' : 'white';
    const church = ph?.sizes === 'church';
    const storeys = shed || church ? 1 : Math.max(1, Math.min(3, Math.floor((wallH - 0.2) / 2.7)));

    // Wände mit Richtung, Länge, Außenseite und Giebelhöhe
    const walls = [];
    for (let i = 0; i < n; i++) {
      const [ax, az] = f[i], [bx, bz] = f[(i + 1) % n];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1.6) continue;
      const ux = (bx - ax) / len, uz = (bz - az) / len;
      let nx = uz, nz = -ux;
      if (pointInPoly((ax + bx) / 2 + nx * 0.3, (az + bz) / 2 + nz * 0.3, f)) { nx = -nx; nz = -nz; }
      // Wanddreiecke dieser Seite als (t, y), damit man die Oberkante an jeder Stelle kennt (Traufe, Giebel)
      const tris = [];
      for (let k = 0; k < b.wall.length; k += 9) {
        const tri = [];
        for (let m = 0; m < 9; m += 3) {
          const px = b.wall[k + m] - ax, pz = b.wall[k + m + 2] - az;
          const t = px * ux + pz * uz;
          if (Math.abs(px * uz - pz * ux) > 0.08 || t < -0.1 || t > len + 0.1) break;
          tri.push([t, b.wall[k + m + 1]]);
        }
        if (tri.length === 3) tris.push(tri);
      }
      walls.push({ ax, az, ux, uz, nx, nz, len, tris });
    }
    if (!walls.length) continue;
    // Straßenseite: die Wand, deren Außenseite am ehesten zur fotografierten Straße zeigt
    let street = null;
    if (ph) {
      let best = 0.35;
      for (const w of walls) {
        if (w.len < 2.5) continue;
        const mx = w.ax + w.ux * w.len / 2, mz = w.az + w.uz * w.len / 2, p = nearStreet(mx, mz);
        if (!p || p.d < 0.5) continue;
        const dot = (w.nx * (p.x - mx) + w.nz * (p.z - mz)) / p.d + Math.min(0.3, w.len / 40);
        if (dot > best) { best = dot; street = w; }
      }
    }
    const roofY = (x, z) => {
      let top = null;
      for (let k = 0; k < b.roof.length; k += 9) {
        const y = triY(x, z, [b.roof[k], b.roof[k + 1], b.roof[k + 2]], [b.roof[k + 3], b.roof[k + 4], b.roof[k + 5]], [b.roof[k + 6], b.roof[k + 7], b.roof[k + 8]]);
        if (y != null && (top == null || y > top)) top = y;
      }
      return top;
    };

    // Oberkante der Wand an der Stelle s (höchster Schnitt einer Senkrechten mit den Wanddreiecken)
    const topAt = (w, s) => {
      let top = -Infinity;
      for (const t of w.tris) for (let i = 0; i < 3; i++) {
        const [t0, y0] = t[i], [t1, y1] = t[(i + 1) % 3];
        if ((s - t0) * (s - t1) > 0 || t0 === t1) continue;
        top = Math.max(top, y0 + (y1 - y0) * (s - t0) / (t1 - t0));
      }
      return top;
    };
    const ground = (w, s) => terrainHeight(w.ax + w.ux * s, w.az + w.uz * s) ?? low;
    const free = (w, s) => !blocked(b, w.ax + w.ux * s + w.nx * 0.5, w.az + w.uz * s + w.nz * 0.5);

    const windowAt = (w, s, yb, ww, wh, lit) => {
      const ym = yb + wh / 2, fb = 0.065;
      box(lit ? 'lit' : 'glass', w, s, ym, 0.02, ww, wh, 0.02);
      box(frame, w, s - ww / 2, ym, 0.045, fb, wh + fb, 0.07);
      box(frame, w, s + ww / 2, ym, 0.045, fb, wh + fb, 0.07);
      box(frame, w, s, yb + wh, 0.045, ww + fb, fb, 0.07);
      box(frame, w, s, yb, 0.045, ww + fb, fb, 0.07);
      if (ww > 0.75) box(frame, w, s, ym, 0.045, 0.05, wh, 0.06);                 // Mittelpfosten
      if (wh > 1.05) box(frame, w, s, yb + wh * 0.7, 0.045, ww, 0.045, 0.06);      // Kämpfer
      box('sill', w, s, yb - 0.05, 0.08, ww + 0.2, 0.05, 0.16);                   // Fensterbank
      if (church) {                                                               // Rundbogen der Kirchenfenster
        const k = 7, rr = ww / 2;
        for (let j = 0; j < k; j++) {
          const a0 = Math.PI * j / k, a1 = Math.PI * (j + 1) / k;
          beam('glass', w, s + Math.cos(a0) * rr * 0.92, yb + wh + Math.sin(a0) * rr * 0.92, s + Math.cos(a1) * rr * 0.92, yb + wh + Math.sin(a1) * rr * 0.92, 0.021, rr * 0.9);
          beam('arch', w, s + Math.cos(a0) * (rr + 0.12), yb + wh + Math.sin(a0) * (rr + 0.12), s + Math.cos(a1) * (rr + 0.12), yb + wh + Math.sin(a1) * (rr + 0.12), 0.03, 0.24);
        }
      } else if (brick) {                                                         // Stichbogen aus Klinker
        const k = 5, span = ww + 0.24, rise = 0.1;
        for (let j = 0; j < k; j++) {
          const t = (j + 0.5) / k - 0.5;
          box('arch', w, s + t * span, yb + wh + 0.13 + rise * (1 - 4 * t * t), 0.025, span / k + 0.03, 0.2, 0.03);
        }
      }
    };
    const doorAt = (w, s, g) => {
      const dw = 1.0, dh = 2.1, key = 'door' + Math.floor(r() * 4), yb = g + 0.15;
      box(key, w, s, yb + dh / 2, 0.03, dw, dh, 0.04);
      box('glass', w, s, yb + dh - 0.35, 0.055, dw * 0.5, 0.35, 0.01);
      box(frame, w, s - dw / 2 - 0.04, yb + dh / 2, 0.05, 0.08, dh + 0.08, 0.09);
      box(frame, w, s + dw / 2 + 0.04, yb + dh / 2, 0.05, 0.08, dh + 0.08, 0.09);
      box(frame, w, s, yb + dh + 0.04, 0.05, dw + 0.16, 0.08, 0.09);
      box('sill', w, s, g + 0.07, 0.3, dw + 0.6, 0.18, 0.6);                     // Stufe
      if (brick) for (let j = 0; j < 5; j++) {
        const t = (j + 0.5) / 5 - 0.5;
        box('arch', w, s + t * (dw + 0.3), yb + dh + 0.2 + 0.1 * (1 - 4 * t * t), 0.02, (dw + 0.3) / 5 + 0.01, 0.2, 0.04);
      }
    };

    // Haustür: an einer langen, freien Wand, unten auf Geländehöhe
    let door = null;
    if (street && ph.door === 'street' && street.len > 2.5) {
      const w = street;
      for (const f of [0.5, 0.35, 0.65, 0.25, 0.75]) {
        const s = w.len * f, g = ground(w, s);
        if (g - low < 1.2 && free(w, s)) { door = { w, s }; doorAt(w, s, g); break; }
      }
    }
    if (!shed && !door && !church) {
      const cand = walls.filter((w) => w.len > 3.5 && free(w, w.len / 2));
      if (cand.length) {
        cand.sort((a, c) => c.len - a.len);
        const w = cand[Math.floor(r() * Math.min(2, cand.length))];
        const s = w.len * (0.3 + r() * 0.4), g = ground(w, s);
        if (g - low < 1.2 && free(w, s)) { door = { w, s }; doorAt(w, s, g); }
      }
    }

    // Fenster je Wand: Spalten mit unregelmäßigen Abständen und Größen, oben teils versetzt oder weggelassen
    const SIZES = shed ? [[0.6, 0.6], [0.8, 0.5]] : church ? [[1.0, 2.4]] : ph?.sizes === 'old' ? [[0.8, 1.4], [0.85, 1.45], [0.75, 1.35]]
      : [[0.62, 1.25], [0.75, 1.35], [0.95, 1.3], [1.15, 1.35], [0.5, 0.75], [1.4, 1.2]];
    for (const w of walls) {
      if (shed && r() < 0.55) continue;
      const front = w === street;               // Straßenseite: wie auf den Fotos ruhiger und vollständiger
      const cols = [];
      let s = 0.7 + r() * 1.2;
      if (church) s = 1.6;
      while (true) {
        const [ww, wh] = SIZES[Math.floor(r() * SIZES.length)];
        if (s + ww > w.len - (church ? 1.2 : 0.6)) break;
        cols.push({ s: s + ww / 2, ww, wh });
        s += ww + (church ? 2.6 : front ? 1.2 + r() * 1.0 : 1.0 + r() * 2.2);
        if (shed) break;
      }
      if (church && cols.length) {                // gleichmäßig über die Wand verteilen
        const used = cols[cols.length - 1].s - cols[0].s, shift = (w.len - used) / 2 - cols[0].s;
        for (const c of cols) c.s += shift;
      }
      for (let st = 0; st < storeys; st++) {
        for (const c of cols) {
          if (r() < (church ? 0 : front ? 0.06 : st === 0 ? 0.22 : 0.3)) continue;
          if (door && door.w === w && Math.abs(c.s - door.s) < c.ww / 2 + 0.9) continue;
          if (!free(w, c.s - c.ww / 2) || !free(w, c.s + c.ww / 2)) continue;
          let wh = st === 0 ? c.wh : Math.min(c.wh, 1.15);
          let yb = low + (shed ? 1.2 : church ? 1.8 : 0.95) + st * 2.7;
          const g = Math.max(ground(w, c.s - c.ww / 2), ground(w, c.s + c.ww / 2));
          // Häuser von den Fotos: Fenster über dem Boden an dieser Stelle, Oberkante dieser Wand statt der niedrigsten Traufe
          if (ph) yb = Math.max(yb, g + (church ? 1.6 : 0.85) + st * 2.7);
          const top = Math.min(ph ? Infinity : eave, topAt(w, c.s - c.ww / 2), topAt(w, c.s + c.ww / 2)) - 0.35 - (church ? c.ww / 2 + 0.2 : 0);
          if (church) wh = Math.min(wh, top - yb);
          if (yb < g + 0.5 || wh < 0.6 || yb + wh > top) continue;
          windowAt(w, c.s, yb, c.ww, wh, r() < 0.35);
        }
      }
      // Giebelfenster: wo die Wand in der Mitte deutlich über die Traufe ragt
      if (shed || !free(w, w.len / 2)) continue;
      const mid = w.len / 2, side = Math.min(topAt(w, 0.3), topAt(w, w.len - 0.3)), peak = topAt(w, mid);
      if (!(peak > side + 1.8) || side < low + 2) continue;
      const wh = Math.min(1.0, (peak - side) * 0.35), yb = side + 0.35, ww = 0.6 + r() * 0.2;
      const fits = (s, ww) => topAt(w, s - ww / 2 - 0.1) > yb + wh + 0.25 && topAt(w, s + ww / 2 + 0.1) > yb + wh + 0.25;
      if (fits(mid - 0.65, ww * 0.85) && fits(mid + 0.65, ww * 0.85) && r() < 0.5) {
        windowAt(w, mid - 0.65, yb, ww * 0.85, wh, r() < 0.3);
        windowAt(w, mid + 0.65, yb, ww * 0.85, wh, r() < 0.3);
      } else if (fits(mid, ww)) windowAt(w, mid, yb, ww, wh, r() < 0.3);
      // Fachwerk im Giebel: Rähm, Ständer und Streben in dunklem Holz
      if (ph?.gable === 'fachwerk') {
        const y0 = side, n = Math.max(2, Math.round(w.len / 1.1));
        beam('beam', w, 0.1, y0, w.len - 0.1, y0, 0.03, 0.18);
        for (let i = 1; i < n; i++) {
          const sv = w.len * i / n, tv = topAt(w, sv) - 0.08;
          if (tv > y0 + 0.4) beam('beam', w, sv, y0, sv, tv, 0.03, 0.14);
          if (i % 2 && tv > y0 + 1.2) beam('beam', w, sv, y0 + 0.1, w.len * (i + 1) / n, Math.min(topAt(w, w.len * (i + 1) / n) - 0.1, y0 + 1.1), 0.032, 0.12);
        }
      }
    }

    // farbige Fläche an der Straßenseite (z. B. die gelbe Wand am dunklen Holzhaus)
    if (street && ph.panel) {
      const w = street, pw = Math.min(w.len * 0.6, 5.5), sv = w.len - pw / 2 - 0.3, g = ground(w, sv);
      const top = Math.min(topAt(w, sv - pw / 2), topAt(w, sv + pw / 2), eave) - 0.3;
      if (top > g + 1.2) box(hex(parseInt(ph.panel.slice(1), 16)), w, sv, (g + 0.25 + top) / 2, 0.03, pw, top - g - 0.25, 0.04);
    }
    // Gauben auf der Straßenseite: kleiner Kasten mit Fenster und flachem Dach in Dachfarbe
    if (street && ph.dormers) {
      const w = street, wallC = toneColor(ph.wall, COLORS.walls, 0xe3d8c2), roofC = toneColor(ph.roof, COLORS.roofs, COLORS.roof);
      for (let i = 0; i < ph.dormers; i++) {
        const sv = w.len * (i + 1) / (ph.dormers + 1), inset = 0.9;
        const fx = w.ax + w.ux * sv - w.nx * inset, fz = w.az + w.uz * sv - w.nz * inset;
        const y0 = roofY(fx, fz), yBack = roofY(fx - w.nx * 1.8, fz - w.nz * 1.8);
        if (y0 == null || yBack == null || yBack < y0 + 0.9) continue;
        const dw = 1.7, dh = Math.min(1.45, yBack - y0 + 0.2);
        const d0 = -inset - 1.0;                       // Mitte des Kastens hinter der Wandflucht
        box(hex(wallC), w, sv, y0 + dh / 2 - 0.15, d0, dw, dh + 0.3, 2.0);
        box(hex(roofC), w, sv, y0 + dh + 0.06, d0 + 0.1, dw + 0.3, 0.12, 2.4);
        const wd = { ...w, ax: w.ax - w.nx * inset, az: w.az - w.nz * inset };   // Fenster in der Front der Gaube
        windowAt(wd, sv, y0 + 0.2, 0.9, Math.max(0.6, dh - 0.45), r() < 0.3);
      }
    }
  }
  const two = { side: THREE.DoubleSide };
  litWindows.side = THREE.DoubleSide;
  const mats = winMats || (winMats = {
    brown: mat(WIN.brown, two), white: mat(WIN.white, two), sill: mat(WIN.sill, two), arch: weathered(mat(WIN.arch, two)),
    glass: new THREE.MeshPhongMaterial({ color: WIN.glass, specular: 0x8899aa, shininess: 90, flatShading: true, ...two }),
    lit: litWindows,
  });
  if (!mats.door0) WIN.door.forEach((c, i) => (mats['door' + i] = mat(c, two)));
  if (!mats.beam) mats.beam = weathered(mat(0x3a2a20, two));
  for (const [key, pos] of Object.entries(parts)) {
    if (!pos.length) continue;
    if (!mats[key] && key[0] === 'c') mats[key] = weathered(mat(parseInt(key.slice(1), 16), two));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mats[key]);
    m.receiveShadow = true;
    parent.add(m);
  }
}

// ---------- Baumarten nach den Straßenfotos ----------
// linde (große runde Krone), obst (klein, breit, heller), fichte (Kegel), thuja (schmale Säule),
// mistel (lichte Krone mit Mistelkugeln, wie die kahlen Bäume auf den Novemberfotos).
// Bäume, die auf den Fotos zu sehen sind, stehen in data/strassenfotos.json; sonst entlang der Straße nach Form, null = wie bisher.
function treeKind(x, z, top, bottom, rad) {
  if (!FOTO) return null;
  let best = null, bd = 3;
  for (const [tx, tz, kind] of FOTO.trees) {
    const d = Math.hypot(tx - x, tz - z);
    if (d < bd) { bd = d; best = kind; }
  }
  if (best) return best;
  const p = nearStreet(x, z);
  if (!p || p.d > FOTO.corridor) return null;
  const hh = top - bottom;
  if (rad <= 1.4 && hh > 3.5) return top > 10 ? 'fichte' : 'thuja';
  if (top < 7.5 && rad >= 1.8) return 'obst';
  return 'linde';
}
const TREE_TINT = { obst: 0x8bb05a, mistel: 0x7d9a4e };
/** Nadelbaum der Höhe 1 und des Radius 1: vier gestufte Kegel übereinander */
function spruceGeometry() {
  const parts = [];
  for (let i = 0; i < 4; i++) {
    const y0 = i * 0.2, h = 0.42 - i * 0.03, rr = 1 - i * 0.22;
    parts.push(new THREE.ConeGeometry(rr, h, 8).translate(0, y0 + h / 2, 0).toNonIndexed());
  }
  const g = mergeGeometries(parts);
  g.computeVertexNormals();
  return g;
}
const MISTEL = 0x6f7f38;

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
  const trunks = [], spruces = [], balls = [];
  let ci = 0;
  const out = new THREE.Vector3();
  M.trees.forEach(([x, z, g, bottom, top, rad], i) => {
    const kind = treeKind(x, z, top, bottom, rad);
    const hh = Math.max(1.5, top - bottom);
    if (kind === 'fichte' || kind === 'thuja') {
      // Nadelbaum: gestufte Kegel (Fichte) bzw. schmale Säule (Thuja), dunkles Grün
      const thuja = kind === 'thuja', rr = thuja ? Math.min(rad, 1.1) : rad * 0.85, h = top - (thuja ? 0.3 : 1.2);
      spruces.push({ x, z, g: g + (thuja ? 0.3 : 1.2), h, rr, thuja, tint: r() });
      blobs.push({ x, y: g + top * 0.5, z, rx: rr * 0.8, ry: top * 0.5, rz: rr * 0.8 });
      const tr = 0.1 + top * 0.01;
      trunks.push(new THREE.CylinderGeometry(tr * 0.7, tr, 1.6, 7).translate(x, g + 0.6, z));
      trunkCols.push({ x, z, r: tr, top: g + 1.4 });
      return;
    }
    const sparse = kind === 'mistel';
    const cy = g + bottom + hh * 0.5, ry = hh * (kind === 'obst' ? 0.48 : 0.55);
    const tint = TREE_TINT[kind] ?? COLORS.crowns[Math.floor(r() * COLORS.crowns.length)];
    m.compose(v.set(x, cy, z), q.identity(), s.set(rad * 0.52, ry * 0.55, rad * 0.52));
    blobs.push({ x, y: cy, z, rx: rad * 0.8, ry: ry * 0.85, rz: rad * 0.8 });
    if (sparse) m.compose(v.set(x, cy, z), q.identity(), s.set(rad * 0.3, ry * 0.35, rad * 0.3));
    cores.setMatrixAt(ci, m);
    cores.setColorAt(ci++, c.setHex(tint).multiplyScalar(0.38));
    const n = Math.round(THREE.MathUtils.clamp(rad * rad * hh * 1.3, 60, 700) * Q.leaves * (sparse ? 0.4 : 1));
    if (sparse) {
      // Mistelkugeln oben in der Krone
      const nb = 3 + Math.floor(r() * 4);
      for (let k = 0; k < nb; k++) {
        const a = r() * Math.PI * 2, d = rad * (0.3 + r() * 0.5);
        balls.push([x + Math.cos(a) * d, cy + ry * (r() * 0.7 - 0.05), z + Math.sin(a) * d, 0.28 + r() * 0.22]);
      }
    }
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
    trunkCols.push({ x, z, r: tr, top: g + th });
    for (let k = 0; k < (sparse ? 6 : 3); k++) {
      const a = r() * Math.PI * 2, len = rad * (sparse ? 0.85 : 0.7);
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
    blobs.push({ x, y: cy, z, rx: rad * 0.85, ry: hh * 0.5, rz: rad * 0.85, bush: true });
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
  // Fichten als gestufte Kegel, Thujen als schmale, oben runde Säulen
  for (const thuja of [false, true]) {
    const list = spruces.filter((t) => t.thuja === thuja);
    if (!list.length) continue;
    const geo = thuja ? new THREE.IcosahedronGeometry(1, 1).translate(0, 1, 0).scale(1, 0.5, 1) : spruceGeometry();
    const sp = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), list.length);
    list.forEach((t, k) => {
      sp.setMatrixAt(k, m.compose(v.set(t.x, t.g, t.z), q.identity(), s.set(t.rr, t.h, t.rr)));
      sp.setColorAt(k, c.setHex(thuja ? 0x3f5a30 : [0x34502e, 0x3b5733, 0x2f4a2a][Math.floor(t.tint * 3)]));
    });
    add(sp);
  }
  if (balls.length) {
    const bm = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshLambertMaterial({ color: MISTEL, flatShading: true }), balls.length);
    balls.forEach(([x, y, z, rr], k) => bm.setMatrixAt(k, m.compose(v.set(x, y, z), q.identity(), s.set(rr, rr * 0.85, rr))));
    add(bm);
  }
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
  material.uniforms.uPaint.value = paintMap.texture;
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
  // Gras in der übrigen Gemeinde: 10-m-Felder entstehen rund um den Spieler und verschwinden wieder
  const GRASSY = { [GRASS_C.GRASS]: 1, [GRASS_C.MEADOW]: 0.9, [GRASS_C.GREENFIELD]: 0.8, [GRASS_C.REED]: 1, [GRASS_C.FOREST]: 0.25, [GRASS_C.FIELD]: 0.12 };
  const outer = new Map();
  function outerChunk(i, j) {
    const spots = [], lifts = [], kinds = [];
    const x0 = i * CHUNK, z0 = j * CHUNK;
    const want = Math.round(CHUNK * CHUNK * PER_M2);
    const near = W.housesNear(x0 + CHUNK / 2, z0 + CHUNK / 2).filter((h) => h.rb[0] < x0 + CHUNK && h.rb[1] > x0 && h.rb[2] < z0 + CHUNK && h.rb[3] > z0);
    for (let k = 0; k < want; k++) {
      const x = x0 + r() * CHUNK, z = z0 + r() * CHUNK;
      if (x * x + z * z < 99 * 99) continue;
      const cl = W.classAt(x, z), dens = GRASSY[cl];
      if (!dens || r() > dens) continue;
      const y = W.heightAt(x, z);
      if (y == null || near.some((h) => inBox(h.foot, x, z) && pointInPoly(x, z, h.foot))) continue;
      const kind = cl === GRASS_C.MEADOW || cl === GRASS_C.REED || cl === GRASS_C.FIELD ? 1 : r() < 0.25 ? 1 : 0;
      spots.push(x, z, r() * 6.283, (kind ? r.range(0.28, 0.6) : r.range(0.16, 0.34)) * (r() < 0.03 ? 1.8 : 1));
      lifts.push(y - 0.02); kinds.push(kind);
    }
    if (!lifts.length) return { mesh: null, n: 0, x: x0 + CHUNK / 2, z: z0 + CHUNK / 2 };
    const base = clumps[(i * 7 + j * 3 & 0xffff) % 3];
    const g = new THREE.InstancedBufferGeometry();
    g.index = base.index;
    g.attributes.position = base.attributes.position;
    g.attributes.h = base.attributes.h;
    g.setAttribute('spot', new THREE.InstancedBufferAttribute(new Float32Array(spots), 4));
    g.setAttribute('lift', new THREE.InstancedBufferAttribute(new Float32Array(lifts), 1));
    g.setAttribute('kind', new THREE.InstancedBufferAttribute(new Float32Array(kinds), 1));
    g.instanceCount = lifts.length;
    const lo = Math.min(...lifts), hi = Math.max(...lifts);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(x0 + CHUNK / 2, (lo + hi) / 2 + 0.4, z0 + CHUNK / 2), CHUNK * 0.75 + (hi - lo) / 2 + 1);
    const mesh = new THREE.Mesh(g, material);
    mesh.receiveShadow = true;
    scene.add(mesh);
    return { mesh, g, n: lifts.length, x: x0 + CHUNK / 2, z: z0 + CHUNK / 2 };
  }
  const fade = (c, d) => {
    c.mesh.visible = d < Q.range;
    const f = d < 15 ? 1 : d < 30 ? 0.55 : d < 50 ? 0.3 : 0.15;
    c.g.instanceCount = Math.floor(c.n * Q.grass * f);
  };
  return {
    material, outer,
    update(px, pz) {
      for (const c of chunks) fade(c, Math.hypot(c.x - px, c.z - pz) - CHUNK * 0.7);
      if (!W) return;
      const R = Q.range + CHUNK;
      const todo = [];
      for (let i = Math.floor((px - R) / CHUNK); i <= Math.floor((px + R) / CHUNK); i++)
        for (let j = Math.floor((pz - R) / CHUNK); j <= Math.floor((pz + R) / CHUNK); j++) {
          const cx = (i + 0.5) * CHUNK, cz = (j + 0.5) * CHUNK, d = Math.hypot(cx - px, cz - pz);
          if (outer.has(i * 100000 + j) || d > R || cx * cx + cz * cz < 90 * 90) continue;
          if (W.heightAt(cx, cz) == null) continue;                 // Kachel noch nicht geladen
          todo.push([d, i, j]);
        }
      todo.sort((a, b) => a[0] - b[0]);
      for (const [, i, j] of todo.slice(0, 8)) outer.set(i * 100000 + j, outerChunk(i, j));   // die nächsten zuerst
      for (const [key, c] of outer) {
        const d = Math.hypot(c.x - px, c.z - pz) - CHUNK * 0.7;
        if (d > R + 30) {
          if (c.mesh) { scene.remove(c.mesh); c.g.dispose(); }
          outer.delete(key);
        } else if (c.mesh) fade(c, d);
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
  const mesh = new THREE.Mesh(g, roadMaterial(color, rough));
  mesh.receiveShadow = true;
  scene.add(mesh);
}
const roadMats = new Map();
function roadMaterial(color, rough) {
  const key = color + '_' + !!rough;
  if (roadMats.has(key)) return roadMats.get(key);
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
  m.customProgramCacheKey = () => 'road' + !!rough;
  roadMats.set(key, m);
  return m;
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
    shelters.push({ x: rx, z: rz, ca, sa, hw: 1.75, hd: 0.85, y0: y, top: y + 2.42 });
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

// ---------- Dinge von den Straßenfotos: Schilder, Fahrradbügel, Hecke, Laternen, Findlinge, Mauern, Zäune ----------
function buildPhotoExtras() {
  if (!FOTO) return;
  const parts = new Map();          // Farbe → Geometrien
  const put = (color, g) => { if (!parts.has(color)) parts.set(color, []); parts.get(color).push(g.index ? g.toNonIndexed() : g); };
  const box = (color, w, h, d, x, y, z, yaw = 0) => put(color, new THREE.BoxGeometry(w, h, d).rotateY(yaw).translate(x, y, z));
  const cyl = (color, r, h, x, y, z) => put(color, new THREE.CylinderGeometry(r, r, h, 8).translate(x, y, z));
  const gy = (x, z) => terrainHeight(x, z) ?? groundLevel;
  const C = (v) => parseInt(v.slice(1), 16);
  const METAL = 0x5d6266, POLE = 0x9aa0a4;
  // Linie in Stücke von etwa step Metern teilen: [x, z, yaw entlang der Linie]
  const along = (line, step) => {
    const out = [];
    for (let k = 0; k + 1 < line.length; k++) {
      const [x0, z0] = line[k], [x1, z1] = line[k + 1], len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(len / step));
      const yaw = Math.atan2(x1 - x0, z1 - z0);
      for (let i = 0; i < n; i++) out.push([x0 + (x1 - x0) * (i + 0.5) / n, z0 + (z1 - z0) * (i + 0.5) / n, yaw, len / n]);
    }
    return out;
  };
  const r = makeRng(77);
  const signFace = (draw) => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    draw(cv.getContext('2d'));
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshLambertMaterial({ map: tex, transparent: true, alphaTest: 0.5, side: THREE.DoubleSide });
  };
  for (const o of FOTO.objects) {
    if (o.type === 'tempo30' || o.type === 'schild') {
      const [x, z] = o.at, y = gy(x, z);
      cyl(POLE, 0.035, 2.5, x, y + 1.25, z);
      const face = o.type === 'tempo30'
        ? signFace((g) => {
          g.fillStyle = '#d22b25'; g.beginPath(); g.arc(32, 32, 31, 0, Math.PI * 2); g.fill();
          g.fillStyle = '#ffffff'; g.beginPath(); g.arc(32, 32, 24, 0, Math.PI * 2); g.fill();
          g.fillStyle = '#111111'; g.font = 'bold 26px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('30', 32, 34);
        })
        : signFace((g) => { g.fillStyle = o.color || '#e8d23a'; g.fillRect(4, 10, 56, 44); g.fillStyle = '#333'; g.fillRect(12, 22, 40, 5); g.fillRect(12, 34, 28, 5); });
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.62), face);
      // Schild schaut den Autos entgegen (gegen die Fahrtrichtung)
      plate.position.set(x, y + 2.15, z);
      plate.rotation.y = o.yaw + Math.PI;
      plate.castShadow = true;
      scene.add(plate);
    } else if (o.type === 'fahrradbuegel') {
      const [x0, z0] = o.at, sx = Math.sin(o.yaw), sz = Math.cos(o.yaw);
      for (let i = 0; i < (o.n || 1); i++) {
        const x = x0 + sx * i * 1.1, z = z0 + sz * i * 1.1, y = gy(x, z);
        // Bügel quer zur Straße: zwei Pfosten und ein Bogen oben
        const qx = Math.cos(o.yaw) * 0.4, qz = -Math.sin(o.yaw) * 0.4;
        cyl(POLE, 0.03, 0.8, x + qx, y + 0.4, z + qz);
        cyl(POLE, 0.03, 0.8, x - qx, y + 0.4, z - qz);
        box(POLE, 0.06, 0.06, 0.8, x, y + 0.82, z, o.yaw + Math.PI / 2);
      }
    } else if (o.type === 'hecke') {
      for (const [x, z, yaw, len] of along(o.line, 1.5)) {
        const y = gy(x, z), h = o.h * (0.9 + r() * 0.2), w = 0.85 + r() * 0.3;
        box(0x3b5a2c, w, h, len + 0.1, x, y + h / 2, z, yaw);
        put(0x45662f, new THREE.IcosahedronGeometry(1, 0).scale(w * 0.6, 0.35, len * 0.45).rotateY(yaw + r() * 0.3).translate(x, y + h, z));
        blobs.push({ x, y: y + h / 2, z, rx: 0.8, ry: h / 2, rz: 0.8, bush: true });
      }
    } else if (o.type === 'laterne') {
      // einarmige Laterne mit Glockenschirm, der Arm zeigt zur Straße
      const [x, z] = o.at, y = gy(x, z), p = nearStreet(x, z);
      const a = p && p.d > 0.3 ? Math.atan2(p.x - x, p.z - z) : o.yaw;
      const ex = x + Math.sin(a) * 0.9, ez = z + Math.cos(a) * 0.9;
      cyl(METAL, 0.065, 4.6, x, y + 2.3, z);
      box(METAL, 0.05, 0.05, 0.95, (x + ex) / 2, y + 4.62, (z + ez) / 2, a);
      put(METAL, new THREE.ConeGeometry(0.26, 0.32, 10).translate(ex, y + 4.42, ez));
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 6), lampGlow.material);
      bulb.position.set(ex, y + 4.27, ez);
      scene.add(bulb);
      // ohne eigenes Licht: jedes weitere Punktlicht kostet ohne Grafikkarte spürbar
    } else if (o.type === 'findlinge') {
      let k = 0;
      for (const [x, z] of along(o.line, 2.4)) {
        const y = gy(x, z), rr = 0.32 + r() * 0.25;
        const g = new THREE.DodecahedronGeometry(1, 0).scale(rr * 1.2, rr * 0.75, rr).rotateY(r() * 3).translate(x, y + rr * 0.35, z);
        put(C(o.colors[k++ % o.colors.length]), g);
      }
    } else if (o.type === 'steinmauer') {
      for (const [x, z, yaw, len] of along(o.line, 2)) {
        const y = gy(x, z);
        box(0x8b8478, 0.5, o.h + 0.2, len + 0.05, x, y + (o.h - 0.2) / 2, z, yaw);
        if (o.rail) {
          box(0x7a6150, 0.1, 0.6, 0.1, x, y + o.h + 0.3, z);
          box(0x7a6150, 0.07, 0.09, len + 0.05, x, y + o.h + 0.55, z, yaw);
        }
      }
    } else if (o.type === 'lattenzaun' || o.type === 'gitterzaun') {
      const iron = o.type === 'gitterzaun', col = iron ? 0x26282a : C(o.color || '#8f8a80');
      let run = 0;
      for (const [x, z, yaw, len] of along(o.line, 0.5)) {
        const y = gy(x, z);
        box(col, iron ? 0.025 : 0.08, o.h, iron ? 0.025 : 0.02, x, y + o.h / 2, z, yaw + Math.PI / 2);
        if (iron) box(col, 0.025, o.h, 0.025, x + Math.sin(yaw) * len / 2, y + o.h / 2, z + Math.cos(yaw) * len / 2);
        box(col, 0.04, 0.06, len, x, y + o.h * 0.25, z, yaw);
        box(col, 0.04, 0.06, len, x, y + o.h * 0.85, z, yaw);
        run += len;
        if (run > 3) { run = 0; box(C(o.pillars), 0.42, o.h + 0.25, 0.42, x, y + (o.h + 0.25) / 2, z); }
      }
    }
  }
  for (const [color, list] of parts) add(new THREE.Mesh(mergeGeometries(list), weathered(mat(color))));
}

// ---------- Stimmung und Grafikstufe ----------
function applyMood() {
  const m = MOODS[moodIx];
  installFog(m, groundLevel);
  scene.traverse((o) => { if (o.material) [].concat(o.material).forEach((x) => (x.needsUpdate = true)); });
  const dir = new THREE.Vector3(...m.sun).normalize();
  U.sun.value.copy(dir);
  sun.target.position.set(shadowAt.x, 0, shadowAt.z);
  sun.position.copy(dir).multiplyScalar(220).add(sun.target.position);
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
  litWindows.color.setHex(m.lamps > 0.5 ? 0x000000 : 0x3b4b56);
  litWindows.emissive.setRGB(1, 0.66, 0.32).multiplyScalar(m.lamps > 0.5 ? 0.9 : 0);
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

// ---------- Höhen und Kollision ----------
// Gelände, Terrasse, Dächer (man kann hochklettern und drauf laufen), Wartehäuschen, Baumstämme.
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
function triY(x, z, a, b, c) {
  const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
  if (Math.abs(d) < 1e-9) return null;
  const l1 = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d;
  const l2 = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
  const l3 = 1 - l1 - l2;
  return l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6 ? l1 * a[1] + l2 * b[1] + l3 * c[1] : null;
}
function terrainHeight(x, z) {
  for (const [a, b, c] of cells.get(Math.floor(x / CELL) * 10000 + Math.floor(z / CELL)) || []) {
    const y = triY(x, z, a, b, c);
    if (y != null) return y;
  }
  return W ? W.heightAt(x, z) : null;
}
/** Häuser in der Nähe: die der Mitte und die der geladenen Gemeinde-Kacheln */
const housesAt = (x, z) => (W && x * x + z * z > 140 * 140 ? W.housesNear(x, z) : W ? houses.concat(W.housesNear(x, z)) : houses);
const trunksAt = (x, z) => (W ? trunkCols.concat(W.trunksNear(x, z)) : trunkCols);
const blobsAt = (x, z) => (W ? blobs.concat(W.blobsNear(x, z)) : blobs);
function onDeck(x, z) {
  for (const j of decks) {
    const dx = j.x1 - j.x0, dz = j.z1 - j.z0, L2 = dx * dx + dz * dz;
    const t = ((x - j.x0) * dx + (z - j.z0) * dz) / L2;
    if (t < 0 || t > 1) continue;
    if (Math.hypot(x - (j.x0 + t * dx), z - (j.z0 + t * dz)) < j.width / 2) return j.y;
  }
  return null;
}
/** höchster Dachpunkt über (x, z) samt Dreieck, oder null */
function roofAt(x, z) {
  let best = null;
  for (const h of housesAt(x, z)) {
    const b = h.rb;
    if (x < b[0] || x > b[1] || z < b[2] || z > b[3]) continue;
    for (const t of h.roof) {
      const y = triY(x, z, t[0], t[1], t[2]);
      if (y != null && (!best || y > best.y)) best = { y, t, h };
    }
  }
  return best;
}
const inShelter = (s, x, z, pad = 0) => {
  const dx = x - s.x, dz = z - s.z;
  const lx = dx * s.ca - dz * s.sa, lz = dx * s.sa + dz * s.ca;
  return Math.abs(lx) < s.hw + pad && Math.abs(lz) < s.hd + pad;
};
const STEP = 0.45;
/** Boden unter den Füßen: Gelände/Terrasse, oder Dach bzw. Häuschen, wenn man darüber steht */
function groundAt(x, z, feet = Infinity) {
  let g = onDeck(x, z) ?? terrainHeight(x, z);
  if (g == null) return null;
  const r = roofAt(x, z);
  if (r && r.y <= feet + STEP && r.y > g) g = r.y;
  for (const s of shelters) if (inShelter(s, x, z) && s.top <= feet + STEP && s.top > g) g = s.top;
  return g;
}
function inHouse(x, z) {
  for (const h of housesAt(x, z)) if (inBox(h.foot, x, z) && pointInPoly(x, z, h.foot)) return h;
  return null;
}
/** blockiert an (x, z) für jemanden mit Füßen auf Höhe feet? (Hauswand, Stamm, Häuschen) */
function solidAt(x, z, feet) {
  if (inHouse(x, z)) { const r = roofAt(x, z); if (!r || r.y > feet + STEP) return 'house'; }
  for (const t of trunksAt(x, z)) if (feet < t.top && Math.hypot(x - t.x, z - t.z) < t.r + 0.22) return 'trunk';
  for (const s of shelters) if (feet < s.top - STEP && inShelter(s, x, z, 0.15)) return 'shelter';
  return null;
}
function walkable(x, z, feet = -Infinity) {
  if (onDeck(x, z) != null) return !solidAt(x, z, feet === -Infinity ? onDeck(x, z) : feet);
  if (!inPlay(x, z) || terrainHeight(x, z) == null) return false;
  const f = feet === -Infinity ? terrainHeight(x, z) : feet;
  if (solidAt(x, z, f)) return false;
  // Körper hat 25 cm Radius: auch rundherum nicht in Wände laufen
  for (const [ox, oz] of [[0.25, 0], [-0.25, 0], [0, 0.25], [0, -0.25]]) if (solidAt(x + ox, z + oz, f) === 'house') return false;
  return true;
}

/** im Spielfeld? Die feine Mitte oder innerhalb der Gemeindegrenze, aber nicht im See */
function inPlay(x, z) {
  if (pointInPoly(x, z, M.area)) return true;
  return !!W && W.inside(x, z) && W.classAt(x, z) !== WATER;
}

// Farbbälle: wo schlagen sie ein? Gelände, Dach, Wand, Stamm, Häuschen, Laub (schluckt den Ball)
const _n = new THREE.Vector3();
function collide(prev, p) {
  const g = onDeck(p.x, p.z) ?? terrainHeight(p.x, p.z);
  if (g == null) return p.y < groundLevel - 30 ? { point: p.clone(), normal: _n.set(0, 1, 0).clone(), kind: 'ground' } : null;
  if (p.y <= g) {
    // genau auf die Oberfläche zurück
    const k = (prev.y - g) / Math.max(1e-4, prev.y - p.y);
    const q = prev.clone().lerp(p, THREE.MathUtils.clamp(k, 0, 1));
    q.y = (onDeck(q.x, q.z) ?? terrainHeight(q.x, q.z) ?? g);
    return { point: q, normal: new THREE.Vector3(0, 1, 0), kind: 'ground' };
  }
  const r = roofAt(p.x, p.z);
  if (r && p.y <= r.y + 0.02) {
    const h = inHouse(prev.x, prev.z);
    const pr = roofAt(prev.x, prev.z);
    if (pr && prev.y > pr.y - 0.05) {
      const [a, b, c] = r.t;
      const n = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).cross(new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2])).normalize();
      if (n.y < 0) n.negate();
      return { point: new THREE.Vector3(p.x, r.y, p.z), normal: n, kind: 'roof' };
    }
    if (inHouse(p.x, p.z) && !h) return wallHit(prev, p, inHouse(p.x, p.z));
  }
  for (const t of trunksAt(p.x, p.z)) {
    if (p.y > t.top) continue;
    const d = Math.hypot(p.x - t.x, p.z - t.z);
    if (d < t.r + R_BALL) { const n = new THREE.Vector3(p.x - t.x, 0, p.z - t.z).normalize(); return { point: new THREE.Vector3(t.x + n.x * t.r, p.y, t.z + n.z * t.r), normal: n, kind: 'wall' }; }
  }
  for (const b of blobsAt(p.x, p.z)) {
    const dx = (p.x - b.x) / b.rx, dy = (p.y - b.y) / b.ry, dz = (p.z - b.z) / b.rz;
    if (dx * dx + dy * dy + dz * dz < 1) return { point: p.clone(), normal: new THREE.Vector3(dx, dy, dz).normalize(), kind: 'soft' };
  }
  for (const s of shelters) {
    if (p.y > s.top || p.y < s.y0 || !inShelter(s, p.x, p.z)) continue;
    if (prev.y > s.top - 0.1) return { point: new THREE.Vector3(p.x, s.top, p.z), normal: new THREE.Vector3(0, 1, 0), kind: 'roof' };
    const n = new THREE.Vector3(prev.x - p.x, 0, prev.z - p.z).normalize();
    return { point: prev.clone(), normal: n, kind: 'wall' };
  }
  return null;
}
const R_BALL = 0.075;
function wallHit(prev, p, h) {
  // nächste Kante des Grundrisses: Normale zeigt nach außen
  let best = null;
  const f = h.foot;
  for (let i = 0; i < f.length; i++) {
    const a = f[i], b = f[(i + 1) % f.length];
    const ex = b[0] - a[0], ez = b[1] - a[1], L2 = ex * ex + ez * ez;
    const t = THREE.MathUtils.clamp(((p.x - a[0]) * ex + (p.z - a[1]) * ez) / L2, 0, 1);
    const cx = a[0] + ex * t, cz = a[1] + ez * t, d = Math.hypot(p.x - cx, p.z - cz);
    if (!best || d < best.d) best = { d, cx, cz, ex, ez };
  }
  const n = new THREE.Vector3(best.ez, 0, -best.ex).normalize();
  if (n.x * (prev.x - best.cx) + n.z * (prev.z - best.cz) < 0) n.negate();
  return { point: new THREE.Vector3(best.cx, p.y, best.cz), normal: n, kind: 'wall' };
}

// ---------- Spieler ----------
// pos = Füße. Weiche Bewegung: Geschwindigkeit baut sich auf und klingt aus, Blick mit leichter Trägheit,
// Kopfwippen, Stufen werden weich ausgeglichen, Ducken (C/Strg), Klettern (an der Wand Leertaste halten).
const player = { pos: new THREE.Vector3(), vel: new THREE.Vector2(), vy: 0, yaw: 0, pitch: 0, fly: false, onGround: true,
  eye: 0, crouch: 0, climbing: false, climbFrom: 0, dead: false, deadT: 0 };
const look = { yaw: 0, pitch: 0 };
let bob = 0, bobAmp = 0, baseFov = 66, fovNow = 66, shake = 0, land = 0, lastStep = 0;
const keys = new Set();
const joy = { x: 0, y: 0 };
let touchJump = false, touchCrouch = false;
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
  player.eye = player.pos.y + EYE;
  setView(yaw, -0.55);
}
function setView(yaw, pitch) { player.yaw = look.yaw = yaw; player.pitch = look.pitch = pitch; }
function teleport(x, z, yaw, pitch) {
  player.pos.set(x, groundAt(x, z) ?? 0, z);
  player.eye = player.pos.y + EYE;
  player.vel.set(0, 0); player.vy = 0;
  player.fly = false; player.climbing = false; $('btn-fly').classList.remove('on');
  setView(yaw, pitch);
}

addEventListener('keydown', (e) => {
  if (e.target.id === 'chat-in' && e.code === 'Escape') { e.target.blur(); document.body.classList.remove('chat-typing'); return; }
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Tab') { e.preventDefault(); $('scores').classList.add('big'); }
  if ((e.code === 'Enter' || e.code === 'NumpadEnter') && game.active && $('start').classList.contains('hidden')) {
    e.preventDefault(); keys.clear(); firing = false;
    document.exitPointerLock?.();
    const C = game.chat();
    if (C.mobile()) C.setOpen(true);
    document.body.classList.add('chat-typing');
    $('chat-in').focus();
    return;
  }
  if (keys.has(e.code)) return;
  keys.add(e.code);
  if (e.code === 'KeyF') toggleFly();
  if (e.code === 'KeyH') goHome();
  if (e.code === 'KeyU') overview();
  if (e.code === 'KeyL') $('btn-mood').click();
  if (e.code === 'KeyG') $('btn-quality').click();
  if (e.code === 'KeyR') randomSpot();
  if (e.code === 'KeyM') { sfx.muted = !sfx.muted; feed(sfx.muted ? 'Ton aus' : 'Ton an'); }
  if (e.code === 'Space') jumpOrClimb();
});
addEventListener('keyup', (e) => { keys.delete(e.code); if (e.code === 'Tab') $('scores').classList.remove('big'); });
addEventListener('blur', () => { keys.clear(); firing = false; });

function toggleFly() {
  if (game.playing && !game.afk) return feed('Fliegen geht nur außerhalb einer Runde – oder wenn du aussetzt (AFK)');
  player.fly = !player.fly;
  $('btn-fly').classList.toggle('on', player.fly);
  if (!player.fly) {
    if (groundAt(player.pos.x, player.pos.z) == null || !walkable(player.pos.x, player.pos.z, player.pos.y)) goHome();
    player.vy = 0;
  }
}
const fwd = new THREE.Vector3(), right = new THREE.Vector3();
function wallAhead(reach = 0.8) {
  // Hauswand oder Häuschen direkt voraus, oben erreichbar (bis 16 m)
  fwd.set(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
  for (const d of [0.32, 0.5, reach]) {
    const x = player.pos.x + fwd.x * d, z = player.pos.z + fwd.z * d;
    const s = solidAt(x, z, player.pos.y);
    if (s === 'house') { const r = roofAt(x, z); if (r && r.y - player.pos.y < 16) return s; }
    if (s === 'shelter') return s;
  }
  return null;
}
function jumpOrClimb() {
  if (player.fly || player.dead) return;
  fwd.set(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
  if (!player.climbing && wallAhead()) { player.climbing = true; player.climbFrom = player.pos.y; player.vy = 0; return; }
  if (player.onGround && !player.climbing) { player.vy = JUMP; player.onGround = false; }
}

const canvas = renderer.domElement;
let locked = false, firing = false;
document.addEventListener('pointerlockchange', () => (locked = document.pointerLockElement === canvas));
document.addEventListener('mousemove', (e) => { if (locked) turn(e.movementX * 0.0022, e.movementY * 0.0022); });
function turn(dx, dy) {
  look.yaw -= dx;
  look.pitch = THREE.MathUtils.clamp(look.pitch - dy, -1.5, 1.5);
}
canvas.addEventListener('click', () => { if (!isTouch && !locked) canvas.requestPointerLock(); });
canvas.addEventListener('mousedown', (e) => { if (locked && e.button === 0) { firing = true; fire(); } });
addEventListener('mouseup', (e) => { if (e.button === 0) firing = false; });

// Touch: linke Seite = gehen (ganz durchziehen = rennen), rechte Seite = umsehen, Knöpfe für Werfen/Springen/Ducken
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
const holdBtn = (id, on, off) => {
  const b = $(id);
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); on(); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(ev, () => off());
};
holdBtn('btn-fire', () => { firing = true; fire(); }, () => (firing = false));
holdBtn('btn-jump', () => { touchJump = true; jumpOrClimb(); }, () => (touchJump = false));
holdBtn('btn-crouch', () => (touchCrouch = !touchCrouch), () => {});

function update(dt) {
  const k = isTouch ? 30 : 22;
  player.yaw = damp(player.yaw, look.yaw, k, dt);
  player.pitch = damp(player.pitch, look.pitch, k, dt);
  const p = player.pos;
  const frozen = player.dead || !$('start').classList.contains('hidden');
  let mx = frozen ? 0 : joy.x, mz = frozen ? 0 : -joy.y;
  if (!frozen) {
    if (keys.has('KeyW') || keys.has('ArrowUp')) mz += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) mz -= 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) mx -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) mx += 1;
  }
  const crouchKey = !player.fly && !frozen && (keys.has('KeyC') || keys.has('ControlLeft') || touchCrouch);
  player.crouch = damp(player.crouch, crouchKey && !player.climbing ? 1 : 0, 12, dt);
  const push = Math.min(1, Math.hypot(mx, mz));
  const fast = !crouchKey && (keys.has('ShiftLeft') || keys.has('ShiftRight') || (isTouch && Math.hypot(joy.x, joy.y) > 0.92));
  const speed = player.fly ? FLY * (fast ? 3 : 1) : (fast ? RUN : WALK) * (1 - player.crouch * 0.55);
  const len = Math.hypot(mx, mz);
  if (len > 0) { mx /= len; mz /= len; }
  fwd.set(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
  right.set(-fwd.z, 0, fwd.x);
  const tx = (fwd.x * mz + right.x * mx) * speed * push, tz = (fwd.z * mz + right.z * mx) * speed * push;
  const grip = player.fly ? 4 : !player.onGround ? 2.5 : push > 0 ? 10 : 12;
  player.vel.x = damp(player.vel.x, tx, grip, dt);
  player.vel.y = damp(player.vel.y, tz, grip, dt);
  let moved = 0;
  if (player.fly) {
    const fx = p.x, fz = p.z;
    p.x += player.vel.x * dt; p.z += player.vel.y * dt;
    // auch fliegend nicht über die Gemeindegrenze
    if (W && !W.inside(p.x, p.z) && !pointInPoly(p.x, p.z, M.area)) { p.x = fx; p.z = fz; player.vel.set(0, 0); }
    if (keys.has('Space')) p.y += speed * dt;
    if (keys.has('KeyC')) p.y -= speed * dt;
    const g = groundAt(p.x, p.z);
    if (g != null) p.y = Math.max(p.y, g + 0.5);
    player.eye = p.y + EYE;
  } else if (!player.climbing && !frozen && (keys.has('Space') || touchJump) && wallAhead(0.75) && (push > 0 || !player.onGround)) {
    player.climbing = true; player.climbFrom = p.y; player.vy = 0;
  } else if (player.climbing) {
    // Klettern: hoch, solange Leertaste/vorwärts gehalten wird; oben angekommen nach vorn aufs Dach
    const hold = keys.has('Space') || keys.has('KeyW') || keys.has('ArrowUp') || touchJump || joy.y < -0.3;
    player.vel.set(0, 0);
    if (!hold || frozen) { player.climbing = false; }
    else {
      p.y += 2.8 * dt;
      moved = 2.8 * dt * 0.6;
      const ax = p.x + fwd.x * 0.6, az = p.z + fwd.z * 0.6;
      if (!solidAt(ax, az, p.y)) {
        const g = groundAt(ax, az, p.y);
        if (g != null && g <= p.y + 0.05) { p.x = ax; p.z = az; p.y = g; player.climbing = false; player.onGround = true; land = 0.4; sfx.step(0, 0, false); }
      } else if (!wallAhead(0.7)) player.climbing = false;
      if (p.y - player.climbFrom > 16) player.climbing = false;
    }
    player.vy = 0;
    player.eye = damp(player.eye, p.y + EYE, 18, dt);
  } else {
    const ox = p.x, oz = p.z;
    const dx = player.vel.x * dt, dz = player.vel.y * dt;
    if (walkable(p.x + dx, p.z + dz, p.y)) { p.x += dx; p.z += dz; }
    else if (walkable(p.x + dx, p.z, p.y)) { p.x += dx; player.vel.y *= 0.5; }
    else if (walkable(p.x, p.z + dz, p.y)) { p.z += dz; player.vel.x *= 0.5; }
    else player.vel.set(0, 0);
    moved = Math.hypot(p.x - ox, p.z - oz);
    const g = groundAt(p.x, p.z, p.y) ?? p.y;
    player.vy -= GRAVITY * dt;
    p.y += player.vy * dt;
    const wasAir = !player.onGround;
    player.onGround = false;
    if (p.y <= g) {
      if (wasAir && player.vy < -6) { land = Math.min(1, -player.vy / 14); sfx.step(0, 0, false); }
      p.y = g; player.vy = 0; player.onGround = true;
    }
    // vom Dach gelaufen: ab hier fallen
    const eyeH = THREE.MathUtils.lerp(EYE, CROUCH_EYE, player.crouch);
    player.eye = player.onGround && Math.abs(player.eye - (p.y + eyeH)) < 0.6 ? damp(player.eye, p.y + eyeH, 14, dt) : p.y + eyeH;
  }
  // Schritte: Kopf wippt, schwankt leicht zur Seite, leises Schrittgeräusch
  const sp = dt ? moved / dt : 0;
  bob += moved * Math.PI / (sp > 4 ? 2.1 : 1.45);
  if (player.onGround && Math.floor(bob / Math.PI) !== lastStep) { lastStep = Math.floor(bob / Math.PI); if (sp > 0.5) sfx.step(0, 0, player.crouch > 0.5); }
  bobAmp = damp(bobAmp, (player.onGround || player.climbing) && !player.fly ? Math.min(1.2, sp / 4.2) : 0, 8, dt);
  land = Math.max(0, land - dt * 3);
  shake = Math.max(0, shake - dt * 2.5);
  const sway = Math.sin(bob) * 0.022 * bobAmp;
  const sx = (Math.random() - 0.5) * shake * 0.06, sy = (Math.random() - 0.5) * shake * 0.06;
  let ey = player.eye - Math.abs(Math.sin(bob)) * 0.055 * bobAmp - Math.sin(land * Math.PI) * 0.12;
  let roll = -sway * 0.2;
  if (player.dead) {
    // umgefallen: Blick sinkt zur Seite
    player.deadT = Math.min(1, player.deadT + dt * 1.8);
    const k = 1 - (1 - player.deadT) ** 3;
    ey = p.y + THREE.MathUtils.lerp(player.eye - p.y, 0.35, k);
    roll += k * 1.2;
  }
  camera.position.set(p.x + right.x * sway + sx, ey + sy, p.z + right.z * sway);
  camera.rotation.set(player.pitch + Math.sin(bob * 2) * 0.004 * bobAmp + sy, player.yaw + sx, roll);
  fovNow = damp(fovNow, baseFov + (sp > 4.5 ? 6 : 0) - player.crouch * 3, 4, dt);
  if (Math.abs(camera.fov - fovNow) > 0.01) { camera.fov = fovNow; camera.updateProjectionMatrix(); }
  sky.position.copy(camera.position);
  U.player.value.set(p.x, player.fly ? p.y + 100 : p.y + EYE, p.z);
  const heading = ((-player.yaw / DEG) % 360 + 360) % 360;
  $('pos').textContent = `${(p.y + M.base).toFixed(1)} m ü. NHN · Blick ${Math.round(heading)}°${player.climbing ? ' · klettert' : ''}`;
}

// ---------- Startorte ----------
// Startorte: im Dorf (bis 260 m um die Dorfstraße 2), damit man sich in der großen Gemeinde findet
const SPAWN_R = 260;
function areaBox() {
  if (W) return { x0: -SPAWN_R, x1: SPAWN_R, z0: -SPAWN_R, z1: SPAWN_R };
  const xs = M.area.map((p) => p[0]), zs = M.area.map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
}
/** zufällige freie Stelle, nicht am Rand; im Team-Modus in der eigenen Hälfte, sonst möglichst weit weg von den anderen */
function spotFor(team = -1) {
  const b = areaBox();
  const others = game.dots();
  let best = null;
  for (let i = 0, found = 0; i < 600 && found < 14; i++) {
    let x = b.x0 + Math.random() * (b.x1 - b.x0), z = b.z0 + Math.random() * (b.z1 - b.z0);
    if (team === 0) x = b.x0 + 8 + Math.random() * (b.x1 - b.x0) * 0.3;
    if (team === 1) x = b.x1 - 8 - Math.random() * (b.x1 - b.x0) * 0.3;
    if (W && Math.hypot(x, z) > SPAWN_R) continue;
    if (!(walkable(x, z) && walkable(x + 3, z) && walkable(x - 3, z) && walkable(x, z + 3) && walkable(x, z - 3))) continue;
    found++;
    let d = others.length ? Math.min(...others.map((o) => Math.hypot(o.x - x, o.z - z))) : Math.random() * 100;
    if (W) d = Math.min(d, 90) + Math.random() * 10;     // weit genug weg, aber nicht am anderen Ende des Dorfs
    if (!best || d > best.d) best = { x, z, d };
  }
  return best;
}
function randomSpot(team = game.active ? game.myTeam : -1) {
  if (!M) return;
  if (game.playing && player.dead) return;
  const s = spotFor(team);
  if (!s) return;
  // Blick zur Dorfmitte, damit man gleich etwas sieht
  teleport(s.x, s.z, Math.atan2(s.x, s.z), -3 * DEG);
}
function spawnAt(kind, slot, team) {
  const o = M.objects;
  if (!kind || kind === 'zufall' || team >= 0) return randomSpot(team);
  let x, z, yaw;
  if (kind === 'strasse') { x = 5; z = 15; yaw = 2.6; }
  else if (kind === 'haltestelle') { const [hx, hz] = o.haltestellen[0]; x = hx + 1.5; z = hz + 1.5; yaw = 2.6; }
  else { x = o.platten.x; z = o.platten.z; yaw = o.platten.yaw + Math.PI; }
  const side = (slot % 2 ? 1 : -1) * Math.ceil(slot / 2) * 1.4;
  const sx = x + Math.cos(yaw) * side, sz = z - Math.sin(yaw) * side;
  if (walkable(sx, sz)) teleport(sx, sz, yaw, -4 * DEG); else teleport(x, z, yaw, -4 * DEG);
}
function enterWorld() { $('start').classList.add('hidden'); game.closed(); if (!isTouch) canvas.requestPointerLock?.()?.catch?.(() => {}); }

// ---------- Farbstock ----------
const TANK = 8, REFILL = 0.42, RATE = 0.26;
let ammo = TANK, refillT = 0, lastShot = 0;
const listenerPan = (pt) => {
  const d = pt.distanceTo(camera.position);
  const v = pt.clone().sub(camera.position).normalize();
  return { dist: d, pan: v.dot(right) };
};
const paint = makePaint({
  scene, camera, collide, paintMap,
  groundAt: (x, z, feet) => groundAt(x, z, feet),
});
const soloHex = () => game.myHex;
function fire() {
  if (!M || player.dead || player.fly || game.afk || !$('start').classList.contains('hidden') || game.counting) return;
  const now = performance.now();
  if (now - lastShot < RATE * 1000) return;
  if (ammo < 1) { if (now - lastShot > 300) { sfx.empty(); lastShot = now - RATE * 500; } return; }
  lastShot = now;
  ammo -= 1;
  refillT = 0;
  const s = paint.shoot(soloHex(), game.active ? game.id : -1);
  sfx.throw(0, 0.1);
  game.shot(s.o, s.v);
}
function feed(html, cls = '') {
  const el = document.createElement('div');
  el.innerHTML = html;
  if (cls) el.className = cls;
  $('feed').prepend(el);
  while ($('feed').children.length > 5) $('feed').lastChild.remove();
  setTimeout(() => el.classList.add('out'), 3800);
  setTimeout(() => el.remove(), 4500);
}
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Farbe auf dem Bildschirm, wenn man getroffen wird: Kleckse am Rand, die langsam ablaufen
const sp = $('screen-paint'), spx = sp.getContext('2d');
let spAlpha = 0;
function screenSplat(hex, n = 3) {
  sp.width = innerWidth; sp.height = innerHeight;
  spAlpha = 1;
  spx.globalCompositeOperation = 'source-over';
  for (let i = 0; i < n; i++) {
    const edge = Math.random();
    const x = edge < 0.5 ? (Math.random() < 0.5 ? Math.random() * 0.25 : 0.75 + Math.random() * 0.25) * innerWidth : Math.random() * innerWidth;
    const y = edge >= 0.5 ? (Math.random() < 0.5 ? Math.random() * 0.25 : 0.75 + Math.random() * 0.25) * innerHeight : Math.random() * innerHeight;
    const r = 50 + Math.random() * 90;
    spx.fillStyle = hex;
    spx.globalAlpha = 0.85;
    spx.beginPath(); spx.arc(x, y, r, 0, 7); spx.fill();
    for (let k = 0; k < 14; k++) { const a = Math.random() * 6.28, d = r * (0.9 + Math.random() * 0.8); spx.beginPath(); spx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, 4 + Math.random() * r * 0.22, 0, 7); spx.fill(); }
    for (let k = 0; k < 4; k++) { const dx = x + (Math.random() - 0.5) * r * 1.2, w = 6 + Math.random() * 12; spx.fillRect(dx - w / 2, y, w, r * (1 + Math.random() * 2)); }
  }
  sp.style.opacity = '1';
}
function hitMarker(head, kill) {
  const m = $('hitmark');
  m.className = 'show' + (head ? ' head' : '') + (kill ? ' kill' : '');
  clearTimeout(hitMarker.t);
  hitMarker.t = setTimeout(() => (m.className = ''), kill ? 450 : 220);
}
function damageFrom(pos) {
  if (!pos) return;
  const a = Math.atan2(pos.x - player.pos.x, pos.z - player.pos.z);
  const rel = -(a - (player.yaw + Math.PI));
  const d = $('dmgdir');
  d.style.transform = `rotate(${rel}rad)`;
  d.classList.remove('show'); void d.offsetWidth; d.classList.add('show');
}

// ---------- Spiel ----------
const game = setupGame({
  scene,
  me: () => ({ x: player.pos.x, y: player.pos.y, z: player.pos.z, yaw: player.yaw, c: player.crouch, cl: player.climbing, fly: player.fly }),
  getMood: () => moodIx,
  setMood: (i) => { if (MOODS[i] && i !== moodIx) { moodIx = i; store.set('pinnow-dorf-stimmung', i); applyMood(); } },
  enter: (spawn, slot, team) => {
    if (spawn !== null && M) { player.dead = false; player.deadT = 0; ammo = TANK; spawnAt(spawn, slot, team); }
    enterWorld();
  },
  makeFigure: (name, shirt, paintHex) => makeAvatar({ name, color: shirt, paintColor: paintHex }),
  onShot: (o, v, hex, owner) => {
    paint.fire(o, v, hex, owner);
    const lp = listenerPan(new THREE.Vector3(o[0], o[1], o[2]));
    sfx.throw(lp.dist, lp.pan);
  },
  onDamage: (e) => {
    const at = e.at ? new THREE.Vector3(...e.at) : null;
    if (e.fig && at) { e.fig.av.paintAt(at, e.hex, e.zone === 'head' ? 0.09 : 0.13); if (e.shooterPos) e.fig.av.flinch(Math.atan2(e.shooterPos.x - at.x, e.shooterPos.z - at.z)); }
    if (e.meTarget) {
      sfx.hurt();
      shake = Math.min(1, shake + 0.6);
      screenSplat(e.hex, e.zone === 'head' ? 4 : 2);
      damageFrom(e.shooterPos);
    }
    if (e.meShooter) { hitMarker(e.zone === 'head', e.hp <= 0); sfx.hitMarker(e.zone === 'head'); }
    hud();
  },
  onKilled: (e) => {
    feed(`<b style="color:${e.byHex}">${esc(e.byName)}</b> <span class="ico">${e.head ? '🎯' : '🎨'}</span> <b style="color:${e.targetHex}">${esc(e.targetName)}</b>`, e.meTarget || e.meShooter ? 'mine' : '');
    if (e.meShooter) { sfx.kill(); bigMsg(`Erwischt: ${esc(e.targetName)}${e.head ? ' · Kopftreffer!' : ''}`, e.targetHex); }
    if (e.meTarget) {
      sfx.out();
      player.dead = true; player.deadT = 0; player.climbing = false; firing = false;
      $('dead').classList.remove('hidden');
      $('dead-by').innerHTML = `Erwischt von <b style="color:${e.byHex}">${esc(e.byName)}</b>${e.head ? ' – Kopftreffer' : ''}`;
      deadUntil = performance.now() + 3200;
    }
  },
  onHp: (m) => {
    if (m.respawn) {
      player.dead = false; player.deadT = 0; ammo = TANK;
      $('dead').classList.add('hidden');
      sp.style.opacity = '0';
      randomSpot(game.mode === 'team' ? game.myTeam : -1);
    } else sfx.regen();
    hud();
  },
  onPhase: (phase, info) => {
    $('endscreen').classList.add('hidden');
    if (phase === 'play') {
      countBeeps = -1;
      paint.color = game.myHex;
      $('dead').classList.add('hidden');
    } else if (phase === 'end') {
      const r = info.results;
      sfx.fanfare(r.won);
      $('end-title').textContent = r.winner;
      $('end-title').style.color = r.team ? (r.scores[0] > r.scores[1] ? TEAMS[0].hex : r.scores[1] > r.scores[0] ? TEAMS[1].hex : '') : '';
      $('end-sub').textContent = r.team ? `Rot ${r.scores[0]} : ${r.scores[1]} Blau` : (r.won ? 'Glückwunsch!' : 'Nächste Runde gehört dir.');
      $('end-list').innerHTML = r.rows.map((p, i) => `<li${p.id === info.me ? ' class="me"' : ''}><span class="pl">${i + 1}.</span><span class="dot" style="background:${game.paintOf(p)}"></span><span class="nm">${esc(p.name)}</span><b>${p.k}</b><span class="d">✖ ${p.d}</span></li>`).join('');
      $('endscreen').classList.remove('hidden');
      endShownAt = performance.now();
      player.dead = false;
      $('dead').classList.add('hidden');
      document.exitPointerLock?.();
    } else if (phase === 'lobby') {
      $('start').classList.remove('hidden');
      game.view();
    } else if (phase === 'pre') {
      player.dead = false;
      $('dead').classList.add('hidden');
    }
    hud();
  },
  feed: (t) => feed(esc(t), 'info'),
  hud: () => hud(),
  preview: (hex) => { paint.color = hex; },
  spectate: () => { player.dead = false; $('dead').classList.add('hidden'); enterWorld(); feed('Du setzt aus (AFK) und schaust zu. F = fliegen.', 'info'); },
  chatSound: () => sfx.chat(),
  chatSent: () => {
    document.body.classList.remove('chat-typing');
    if (!$('start').classList.contains('hidden')) return;
    $('chat-in').blur();
    if (!isTouch) canvas.requestPointerLock?.()?.catch?.(() => {});
  },
});
$('chat-in').addEventListener('blur', () => document.body.classList.remove('chat-typing'));
paint.color = game.myHex;
let deadUntil = 0, countBeeps = -1, endShownAt = 0;
function bigMsg(html, hex) {
  const el = $('bigmsg');
  el.innerHTML = html;
  el.style.color = hex || '';
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
}

// ---------- Anzeige ----------
function hud() {
  const on = game.active && (game.phase === 'play' || game.phase === 'end');
  document.body.classList.toggle('ingame', on);
  // Lebenspunkte als Farbtropfen
  const hp = game.hp;
  $('hud-hp').innerHTML = Array.from({ length: HP }, (_, i) => `<span class="drop${i < hp ? '' : ' gone'}"></span>`).join('');
  // Trefferliste
  const el = $('scores');
  if (!on) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  const team = game.mode === 'team';
  const rows = [...game.roster()].sort((a, b) => b.k - a.k || a.d - b.d);
  let html = team
    ? `<div class="teams"><span style="color:${TEAMS[0].hex}">Rot <b>${game.teamScore(0)}</b></span><span style="color:${TEAMS[1].hex}"><b>${game.teamScore(1)}</b> Blau</span></div>`
    : '<div class="h">Treffer</div>';
  html += rows.map((p) => `<div class="r${p.id === game.id ? ' me' : ''}${p.hp <= 0 ? ' out' : ''}"><span class="dot" style="background:${game.paintOf(p)}"></span><span class="n">${esc(p.name)}</span><span class="hp">${'●'.repeat(Math.max(0, p.hp))}${'○'.repeat(Math.max(0, HP - p.hp))}</span><b>${p.k}</b><span class="d">✖${p.d}</span></div>`).join('');
  el.innerHTML = html;
}
function hudTick() {
  if (game.phase === 'play') {
    const t = game.counting ? 0 : game.timeLeft;
    const m = Math.floor(t / 60000), s = Math.floor((t % 60000) / 1000);
    $('hud-timer').textContent = `${m}:${String(s).padStart(2, '0')}`;
    $('hud-timer').classList.toggle('low', t < 30000 && !game.counting);
    if (game.counting) {
      const left = game.countLeft, c = Math.ceil(left / 1000);
      $('count').classList.remove('hidden');
      $('cd-fg').style.strokeDashoffset = String(276.5 * (1 - (left % 1000) / 1000));
      if (c !== countBeeps) {
        countBeeps = c; sfx.beep(false);
        const b = $('cd-num'); b.textContent = c; b.style.animation = 'none'; void b.offsetWidth; b.style.animation = '';
      }
    } else if (!$('count').classList.contains('hidden')) {
      if (countBeeps !== 0) {
        countBeeps = 0; sfx.beep(true);
        const b = $('cd-num'); b.textContent = 'Los!'; b.style.animation = 'none'; void b.offsetWidth; b.style.animation = '';
        $('cd-fg').style.strokeDashoffset = '0';
        setTimeout(() => $('count').classList.add('hidden'), 800);
      }
    }
  }
  if (!$('endscreen').classList.contains('hidden')) {
    const left = Math.max(0, endShownAt + 9000 - performance.now());
    $('end-left').textContent = Math.ceil(left / 1000);
    $('end-bar').style.width = `${(left / 9000) * 100}%`;
  }
  if (player.dead) {
    const left = Math.max(0, deadUntil - performance.now());
    $('dead-left').textContent = left > 0 ? `Weiter in ${Math.ceil(left / 1000)} …` : 'Gleich geht’s weiter …';
  }
  // Farbtank
  $('hud-ammo-fill').style.width = `${(ammo / TANK) * 100}%`;
  $('hud-ammo').classList.toggle('empty', ammo < 1);
  // Bildschirmfarbe läuft langsam ab
  if (spAlpha > 0) { spAlpha = Math.max(0, spAlpha - 0.006); sp.style.opacity = String(Math.min(1, spAlpha * 1.4)); sp.style.transform = `translateY(${(1 - spAlpha) * 40}px)`; }
}

// ---------- Übersichtskarte ----------
const mini = $('minimap');
let mctx = mini.getContext('2d');
let mapView = null;
// Karte der Gemeinde (data/gemeinde/map.png): Ausschnitt rund um den Spieler, Norden oben
const MAP_SPAN = 520;
let gmap = null;
function mapXf() {
  const s = mini.width, k = s / MAP_SPAN;
  const cx = player.pos.x, cz = player.pos.z;
  return { s, k, cx, cz, tx: (x) => s / 2 + (x - cx) * k, tz: (z) => s / 2 + (z - cz) * k };
}
function drawGemeindeMap() {
  if (!gmap) {
    gmap = new Image();
    gmap.src = 'data/gemeinde/' + W.meta.map.file;
  }
  const { s, k, tx, tz } = mapXf();
  const mpp = W.meta.map.mpp, [nx, nz] = W.meta.nw;
  mctx.fillStyle = '#eef0f2'; mctx.fillRect(0, 0, s, s);
  if (gmap.complete && gmap.naturalWidth) {
    mctx.imageSmoothingEnabled = true;
    mctx.drawImage(gmap, tx(nx), tz(nz), gmap.naturalWidth * mpp * k, gmap.naturalHeight * mpp * k);
  }
  mctx.globalAlpha = 0.8;
  const ps = paintMap.size;
  mctx.drawImage(paintMap.texture.image, tx(-ps / 2), tz(-ps / 2), ps * k, ps * k);
  mctx.globalAlpha = 1;
  mctx.font = '600 10px system-ui, sans-serif';
  mctx.textAlign = 'center';
  for (const pl of W.meta.places) {
    const x = tx(pl.x), y = tz(pl.z);
    if (x < -40 || x > s + 40 || y < -10 || y > s + 10) continue;
    mctx.lineWidth = 3; mctx.strokeStyle = 'rgba(255,255,255,0.85)'; mctx.strokeText(pl.name, x, y);
    mctx.fillStyle = '#333'; mctx.fillText(pl.name, x, y);
  }
  return { tx, tz };
}

function drawMinimap() {
  const s = mini.width;
  if (W) {
    const { tx, tz } = drawGemeindeMap();
    return drawMarkers(tx, tz);
  }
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
  // Farbe am Boden auf der Karte
  mctx.globalAlpha = 0.8;
  const ps = paintMap.size;
  mctx.drawImage(paintMap.texture.image, tx(-ps / 2), tz(-ps / 2), ps * k, ps * k);
  mctx.globalAlpha = 1;
  drawMarkers(tx, tz);
}
function drawMarkers(tx, tz) {
  for (const d of game.dots()) {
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
  if ((!mapView && !W) || game.playing) return;
  const r = mini.getBoundingClientRect();
  const v = W ? mapXf() : mapView;
  const x = v.cx + ((e.clientX - r.left) / r.width * mini.width - mini.width / 2) / v.k;
  const z = v.cz + ((e.clientY - r.top) / r.height * mini.width - mini.width / 2) / v.k;
  if (player.fly) player.pos.set(x, player.pos.y, z);
  else if (walkable(x, z)) teleport(x, z, player.yaw, player.pitch);
});

$('btn-fly').onclick = toggleFly;
$('btn-home').onclick = () => { if (game.playing) return feed('Während der Runde: 🎲 Zufallsort'); goHome(); };
$('btn-overview').onclick = () => { if (game.playing) return feed('Übersicht geht nur außerhalb einer Runde'); overview(); };
$('btn-help').onclick = () => { game.view(); $('start').classList.remove('hidden'); document.exitPointerLock?.(); };
$('btn-together').onclick = () => { game.view(); $('start').classList.remove('hidden'); document.exitPointerLock?.(); };
$('btn-start').onclick = () => enterWorld();
$('btn-random-spot').onclick = () => randomSpot();
$('end-close').onclick = () => $('endscreen').classList.add('hidden');
addEventListener('resize', resize);

// Schatten folgen dem Spieler durch die Gemeinde (neu berechnet erst nach 40 m)
const shadowAt = new THREE.Vector3();
function followShadow() {
  const p = player.pos;
  if (Math.hypot(p.x - shadowAt.x, p.z - shadowAt.z) < 40) return;
  shadowAt.set(p.x, 0, p.z);
  const dir = new THREE.Vector3(...MOODS[moodIx].sun).normalize();
  sun.target.position.set(p.x, groundLevel, p.z);
  sun.position.copy(dir).multiplyScalar(220).add(sun.target.position);
  renderer.shadowMap.needsUpdate = true;
}

// ---------- Hauptschleife ----------
const lastG = new THREE.Vector3();
const moved2 = (p) => { if (p.distanceTo(lastG) < 8) return false; lastG.copy(p); return true; };
const clock = new THREE.Clock();
let frame = 0;
renderer.setAnimationLoop(() => {
  if (!grass) return;
  const dt = Math.min(clock.getDelta(), 0.05);
  const now = performance.now();
  U.time.value = clock.elapsedTime;
  update(dt);
  game.update(dt, now);
  // Farbtank füllt sich, wenn man kurz nicht wirft
  refillT += dt;
  if (refillT > 0.5 && ammo < TANK) { ammo = Math.min(TANK, ammo + dt / REFILL); }
  if (firing) fire();
  paint.charging = 0;
  paint.visible = !player.dead && !player.fly;
  paint.update(dt, bob, player.crouch, game.targets(), (owner, id, zone, pt) => {
    if (owner === game.id && game.active) {
      const t = game.targets().find((q) => q.id === id);
      if (!t?.friend) game.hit(id, zone, [+pt.x.toFixed(2), +pt.y.toFixed(2), +pt.z.toFixed(2)]);
    }
    const lp = listenerPan(pt);
    sfx.splat(lp.dist, lp.pan);
  }, (pt) => { const lp = listenerPan(pt); if (lp.dist < 40) sfx.splat(lp.dist, lp.pan); });
  if (frame % 6 === 0) paintMap.flush();
  if (frame % 4 === 0) hudTick();
  $('cross').classList.toggle('hidden', !$('start').classList.contains('hidden') || player.fly);
  scene.fog.near = clock.elapsedTime * 0.6;         // Wind im Nebel
  if (grass && (frame % 4 === 0 || moved2(player.pos))) grass.update(player.pos.x, player.pos.z);
  if (W) {
    W.update(player.pos.x, player.pos.z, { ...Q, view: Math.min(Q.view, MOODS[moodIx].see * 1.6 + 80) });
    followShadow();
  }
  renderer.setRenderTarget(post.target);
  renderer.render(scene, camera);
  post.render(clock.elapsedTime);
  if (frame++ % 3 === 0) drawMinimap();
});

window.pinnow = { W: () => W, grass: () => grass, _update: (dt) => update(dt), player, look, teleport, goHome, overview, groundAt, roofAt, solidAt, wallAhead, fire, randomSpot, game, setMood: (i) => { moodIx = i; applyMood(); }, renderer, keys };

load().catch((err) => {
  console.error(err);
  $('loading').textContent = 'Fehler beim Laden: ' + err.message;
});
