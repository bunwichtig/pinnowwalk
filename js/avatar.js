// Spielfigur: ein Mensch aus Gelenken (Hüfte, Knie, Schulter, Ellbogen) mit prozeduraler Animation
// (Gehen, Rennen, Ducken, Klettern, Werfen, Zucken bei Treffern, Umfallen) und Farbe, die auf dem Körper
// kleben bleibt und nach unten verläuft.
import * as THREE from 'three';

const MAX_HITS = 10;
const NOISE = `
float aHash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float aNoise(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(aHash(i), aHash(i + vec3(1,0,0)), f.x), mix(aHash(i + vec3(0,1,0)), aHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(aHash(i + vec3(0,0,1)), aHash(i + vec3(1,0,1)), f.x), mix(aHash(i + vec3(0,1,1)), aHash(i + vec3(1,1,1)), f.x), f.y), f.z); }`;

/** Material mit Farbflecken: die Treffer liegen in Figur-Koordinaten (Fuß = 0), damit sie mitlaufen. */
function paintable(material, shared) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uHits = shared.hits;
    shader.uniforms.uHitCol = shared.cols;
    shader.uniforms.uRootInv = shared.rootInv;
    shader.vertexShader = 'uniform mat4 uRootInv; varying vec3 vBody;\n' + shader.vertexShader
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vBody = (uRootInv * modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = `uniform vec4 uHits[${MAX_HITS}]; uniform vec3 uHitCol[${MAX_HITS}]; varying vec3 vBody;\n${NOISE}\n` + shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
      {
        float wet = 0.0;
        for (int i = 0; i < ${MAX_HITS}; i++) {
          vec4 h = uHits[i];
          if (h.w <= 0.0) continue;
          vec3 d = vBody - h.xyz;
          float n = aNoise(vBody * 22.0 + float(i) * 3.1) * 0.5 + aNoise(vBody * 60.0) * 0.25;
          // runder Fleck, darunter Rinnsale (unten gestreckt, in Streifen zerlegt)
          float blob = h.w - length(d) - (n - 0.35) * 0.06;
          float down = clamp(-d.y, 0.0, 0.45);
          float streak = aNoise(vec3(vBody.x * 40.0 + float(i), 0.0, vBody.z * 40.0));
          float drip = (h.w * 0.55 - length(vec2(d.x, d.z)) * (1.4 - streak) - down * 0.25) * step(d.y, 0.0) * step(0.45, streak);
          float m = smoothstep(0.0, 0.012, max(blob, drip));
          diffuseColor.rgb = mix(diffuseColor.rgb, uHitCol[i] * (0.85 + n * 0.3), m);
          wet = max(wet, m);
        }
        vPaintWet = wet;
      }`)
      .replace('void main() {', 'float vPaintWet = 0.0;\nvoid main() {')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * vPaintWet * 0.12;');
  };
  material.customProgramCacheKey = () => 'pinnow-avatar';
  return material;
}

function capsule(r, len, mat, seg = 10) {
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, seg), mat);
  m.position.y = -(len / 2 + r * 0.6);
  m.castShadow = true;
  return m;
}

export function makeAvatar({ name, color, paintColor, nameTag = true }) {
  const shared = {
    hits: { value: Array.from({ length: MAX_HITS }, () => new THREE.Vector4(0, 0, 0, 0)) },
    cols: { value: Array.from({ length: MAX_HITS }, () => new THREE.Color()) },
    rootInv: { value: new THREE.Matrix4() },
  };
  const col = new THREE.Color(color);
  const M = {
    shirt: paintable(new THREE.MeshLambertMaterial({ color: col }), shared),
    pants: paintable(new THREE.MeshLambertMaterial({ color: 0x2c3340 }), shared),
    skin: paintable(new THREE.MeshLambertMaterial({ color: 0xe2b896 }), shared),
    shoe: paintable(new THREE.MeshLambertMaterial({ color: 0x24201d }), shared),
    hair: paintable(new THREE.MeshLambertMaterial({ color: 0x3d2b1f }), shared),
    cap: paintable(new THREE.MeshLambertMaterial({ color: col.clone().multiplyScalar(0.55) }), shared),
  };
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0x141414 });

  const root = new THREE.Group();
  const body = new THREE.Group();      // für Kippen beim Umfallen
  root.add(body);
  const hips = new THREE.Group();
  hips.position.y = 0.95;
  body.add(hips);
  // Becken und Oberkörper (gedrehter Umriss, vorne/hinten etwas flacher)
  const pelvis = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 10).scale(1.05, 0.62, 0.78), M.pants);
  pelvis.castShadow = true;
  hips.add(pelvis);
  const spine = new THREE.Group();
  spine.position.y = 0.04;
  hips.add(spine);
  const prof = [[0.0, 0.0], [0.15, 0.0], [0.155, 0.08], [0.15, 0.2], [0.17, 0.33], [0.185, 0.43], [0.165, 0.5], [0.07, 0.56], [0.0, 0.56]]
    .map(([r, y]) => new THREE.Vector2(r, y));
  const torso = new THREE.Mesh(new THREE.LatheGeometry(prof, 18).scale(1, 1, 0.68), M.shirt);
  torso.castShadow = true;
  spine.add(torso);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.1, 8), M.skin);
  neck.position.y = 0.6;
  spine.add(neck);
  const head = new THREE.Group();
  head.position.y = 0.66;
  spine.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.105, 18, 14).scale(0.92, 1.12, 1.0), M.skin);
  skull.position.y = 0.1;
  skull.castShadow = true;
  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(0.95, 1.08, 1.04), M.hair);
  hair.position.set(0, 0.115, 0.008);
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.113, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.42).scale(0.96, 1.0, 1.04), M.cap);
  cap.position.set(0, 0.13, 0);
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.012, 14, 1, false, -Math.PI / 2, Math.PI).scale(1, 1, 1.25), M.cap);
  brim.position.set(0, 0.155, -0.075);
  brim.rotation.x = 0.12;
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.04, 6).rotateX(-Math.PI / 2), M.skin);
  nose.position.set(0, 0.09, -0.105);
  head.add(skull, hair, cap, brim, nose);
  for (const s of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.012, 6, 4), eyeMat);
    eye.position.set(s * 0.036, 0.115, -0.093);
    head.add(eye);
  }

  // Arme: Schulter → Oberarm → Ellbogen → Unterarm → Hand
  const arm = (s) => {
    const sh = new THREE.Group();
    sh.position.set(s * 0.2, 0.47, 0);
    spine.add(sh);
    const upper = capsule(0.058, 0.2, M.shirt);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.068, 10, 8), M.shirt);
    ball.castShadow = true;
    sh.add(upper, ball);
    const el = new THREE.Group();
    el.position.y = -0.3;
    sh.add(el);
    el.add(capsule(0.046, 0.19, M.skin));
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 6).scale(0.8, 1.1, 0.6), M.skin);
    hand.position.y = -0.3;
    hand.castShadow = true;
    el.add(hand);
    return { sh, el, hand };
  };
  const L = arm(-1), R = arm(1);
  // Stock in der rechten Hand, Spitze in Spielerfarbe
  const stick = new THREE.Group();
  const wood = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.019, 0.7, 6), new THREE.MeshLambertMaterial({ color: 0x6b4a2e }));
  wood.position.y = 0.2;
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(paintColor).multiplyScalar(1.8) }));
  tip.position.y = 0.55;
  stick.add(wood, tip);
  stick.position.y = -0.3;
  stick.rotation.x = -1.2;
  R.el.add(stick);

  // Beine: Hüfte → Oberschenkel → Knie → Unterschenkel → Schuh
  const leg = (s) => {
    const hp = new THREE.Group();
    hp.position.set(s * 0.09, -0.02, 0);
    hips.add(hp);
    hp.add(capsule(0.082, 0.3, M.pants));
    const kn = new THREE.Group();
    kn.position.y = -0.44;
    hp.add(kn);
    kn.add(capsule(0.064, 0.3, M.pants));
    const knee = new THREE.Mesh(new THREE.SphereGeometry(0.066, 8, 6), M.pants);
    kn.add(knee);
    const ft = new THREE.Group();
    ft.position.y = -0.46;
    kn.add(ft);
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.08, 0.25).translate(0, -0.01, -0.05), M.shoe);
    shoe.castShadow = true;
    ft.add(shoe);
    return { hp, kn, ft };
  };
  const LL = leg(-1), RL = leg(1);

  let tag = null;
  if (nameTag) {
    tag = makeTag(name, color);
    tag.position.y = 2.15;
    root.add(tag);
  }

  // ---------- Animation ----------
  const st = { phase: 0, speed: 0, crouch: 0, climb: 0, throwT: 9, hitT: 9, hitDir: 0, dead: 0, deadT: 0, air: 0, hitN: 0, lean: 0 };
  const lerp = THREE.MathUtils.lerp;

  function pose(dt) {
    const run = THREE.MathUtils.clamp((st.speed - 2.5) / 3, 0, 1);
    const walk = Math.min(1, st.speed / 1.6);
    st.phase += st.speed * dt * (run > 0.3 ? 2.2 : 2.9);
    const p = st.phase, c = st.crouch, cl = st.climb;
    const A = (0.55 + run * 0.35) * walk * (1 - cl);
    // Beine (positiv = nach vorn; Knie knicken nach hinten, also negativ)
    const swing = Math.sin(p) * A;
    const climbL = Math.sin(p * 1.4) * 0.6, climbR = -climbL;
    LL.hp.rotation.x = swing + c * 1.3 + cl * (0.6 + climbL);
    RL.hp.rotation.x = -swing + c * 1.3 + cl * (0.6 + climbR);
    LL.kn.rotation.x = -(Math.max(0, Math.sin(p + 1.4)) * A * 1.5 + c * 2.2 + cl * (1.0 + climbL));
    RL.kn.rotation.x = -(Math.max(0, Math.sin(p + 1.4 + Math.PI)) * A * 1.5 + c * 2.2 + cl * (1.0 + climbR));
    LL.ft.rotation.x = -(LL.hp.rotation.x + LL.kn.rotation.x) * 0.6;
    RL.ft.rotation.x = -(RL.hp.rotation.x + RL.kn.rotation.x) * 0.6;
    // Hüfte: hoch/runter je Schritt, beim Ducken tief
    hips.position.y = 0.95 - c * 0.4 + Math.abs(Math.cos(p)) * 0.035 * walk * (1 - c) - st.air * 0.05;
    hips.rotation.y = Math.sin(p) * 0.12 * walk;
    spine.rotation.x = -(0.06 * walk + run * 0.22 + c * 0.45) - cl * 0.1;
    spine.rotation.y = -Math.sin(p) * 0.18 * walk;
    // Arme: Gegenschwung (positiv = nach vorn, Ellbogen knickt nach vorn); beim Klettern abwechselnd nach oben greifen
    const aw = Math.sin(p) * A * 0.9;
    L.sh.rotation.x = cl > 0.01 ? lerp(-aw, 2.7 + climbL * 0.6, cl) : -aw + c * 0.5;
    L.sh.rotation.z = -0.1 - run * 0.06;
    L.el.rotation.x = lerp(0.25 + run * 1.0 + c * 0.6, 0.35, cl);
    // rechter Arm trägt den Stock; Werfen: weit nach hinten oben ausholen, dann nach vorn schnellen
    const t = st.throwT;
    let rx = aw * 0.4 + 0.45 + c * 0.3, rel = 0.95;
    if (t < 0.45) {
      const k = t / 0.45;
      rx = k < 0.35 ? lerp(0.45, -2.6, k / 0.35) : lerp(-2.6, 1.5, Math.min(1, (k - 0.35) / 0.3));
      rel = k < 0.35 ? lerp(0.95, 1.7, k / 0.35) : lerp(1.7, 0.2, Math.min(1, (k - 0.35) / 0.3));
    }
    R.sh.rotation.x = cl > 0.5 ? 2.7 + climbR * 0.6 : rx;
    R.sh.rotation.z = 0.12;
    R.el.rotation.x = cl > 0.5 ? 0.35 : rel;
    // Treffer: kurzes Zucken weg von der Trefferrichtung
    const h = Math.max(0, 1 - st.hitT / 0.35);
    body.rotation.x = Math.sin(h * Math.PI) * 0.25 * Math.cos(st.hitDir);
    body.rotation.z = Math.sin(h * Math.PI) * 0.25 * Math.sin(st.hitDir);
    head.rotation.x = -spine.rotation.x * 0.6 + st.lean;
    // Umfallen
    if (st.dead) {
      st.deadT = Math.min(1, st.deadT + dt * 2.2);
      const k = 1 - (1 - st.deadT) ** 3;
      body.rotation.x = -k * Math.PI / 2 * 0.98;
      body.position.y = k * 0.12;
      LL.kn.rotation.x = RL.kn.rotation.x = -0.3 * k; LL.hp.rotation.x = RL.hp.rotation.x = 0;
      L.sh.rotation.x = R.sh.rotation.x = k * 2.8;
    } else { body.position.y = 0; st.deadT = 0; }
  }

  function hit(local, colorHex, r = 0.11) {
    const i = st.hitN++ % MAX_HITS;
    shared.hits.value[i].set(local.x, local.y, local.z, r);
    shared.cols.value[i].set(colorHex);
  }

  return {
    root, st, tag, stick,
    clearPaint() { shared.hits.value.forEach((h) => h.set(0, 0, 0, 0)); st.hitN = 0; },
    /** Farbe am Weltpunkt p ankleben (z. B. wo der Ball traf) */
    paintAt(p, colorHex, r) {
      root.updateMatrixWorld();
      hit(root.worldToLocal(p.clone()), colorHex, r);
    },
    /** Treffer aus Richtung dir (Welt) */
    flinch(fromYaw) { st.hitT = 0; st.hitDir = fromYaw - root.rotation.y; },
    throw() { st.throwT = 0; },
    update(dt) {
      st.throwT += dt; st.hitT += dt;
      pose(dt);
      root.updateMatrixWorld();
      shared.rootInv.value.copy(root.matrixWorld).invert();
    },
    dispose() { root.traverse((o) => { o.geometry?.dispose(); }); Object.values(M).forEach((m) => m.dispose()); },
  };
}

export function makeTag(text, color) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = '600 30px system-ui, sans-serif';
  const w = Math.min(248, g.measureText(text).width + 44);
  g.fillStyle = 'rgba(20,26,30,0.72)';
  g.beginPath(); g.roundRect((256 - w) / 2, 8, w, 46, 23); g.fill();
  g.fillStyle = color; g.beginPath(); g.arc((256 - w) / 2 + 19, 31, 8, 0, 7); g.fill();
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 128 + 9, 32, 200);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, fog: false, transparent: true }));
  s.scale.set(1.5, 0.375, 1);
  s.renderOrder = 10;
  return s;
}
