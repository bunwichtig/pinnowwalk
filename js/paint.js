// Farbstock und Farbe: Bogenwurf mit dem Stock, Farbbälle in Spielerfarbe, Spritzer beim Aufprall,
// Flecken, die sich an den Boden schmiegen, an Wänden nach unten laufen und auf Dächern liegen bleiben,
// dazu eine grobe Farbkarte, mit der sich das Gras einfärbt.
import * as THREE from 'three';

export const SPEED = 30, DROP = 7.5, LIFE = 3, R = 0.075;
const MAX_DECALS = 360, MAX_DROPS = 500;

// ---------- Texturen ----------
function blobCanvas(seed, drips) {
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const W = 128, H = drips ? 256 : 128;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const cx = W / 2, cy = drips ? 64 : 64;
  // Kern aus überlappenden Kreisen, Spritzer rundherum, bei Wänden Rinnsale nach unten
  g.fillStyle = '#fff';
  for (let i = 0; i < 9; i++) {
    const a = rnd() * 6.28, r = rnd() * 14;
    g.beginPath(); g.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 20 + rnd() * 12, 0, 7); g.fill();
  }
  for (let i = 0; i < 22; i++) {
    const a = rnd() * 6.28, r = 34 + rnd() * 26, sz = 1.5 + rnd() * 6;
    g.beginPath(); g.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, sz, 0, 7); g.fill();
    if (rnd() < 0.4) { g.lineWidth = sz * 0.8; g.strokeStyle = '#fff'; g.beginPath(); g.moveTo(cx + Math.cos(a) * 26, cy + Math.sin(a) * 26); g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); g.stroke(); }
  }
  if (drips) {
    for (let i = 0; i < 5; i++) {
      const x = cx + (rnd() - 0.5) * 48, len = 40 + rnd() * 140, w = 3 + rnd() * 5;
      g.fillRect(x - w / 2, cy, w, len);
      g.beginPath(); g.arc(x, cy + len, w * 0.9, 0, 7); g.fill();
    }
  }
  // feuchter Glanz: innen etwas heller
  const grd = g.createRadialGradient(cx - 8, cy - 8, 2, cx, cy, 34);
  grd.addColorStop(0, 'rgba(255,255,255,0)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  return c;
}
function texFrom(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.anisotropy = 4;
  return t;
}

/** grobe Farbkarte des Bodens (40 cm je Pixel), nur damit das Gras die Farbe annimmt */
export function makePaintMap(size = 200, res = 512) {
  const c = document.createElement('canvas');
  c.width = c.height = res;
  const g = c.getContext('2d');
  const tex = new THREE.CanvasTexture(c);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  let dirty = false;
  return {
    texture: tex, size,
    mark(x, z, hex, r) {
      const k = res / size, px = (x + size / 2) * k, pz = (z + size / 2) * k;
      g.fillStyle = hex;
      g.globalAlpha = 0.95;
      g.beginPath(); g.arc(px, pz, Math.max(1.2, r * k), 0, 7); g.fill();
      for (let i = 0; i < 5; i++) { const a = Math.random() * 6.28, d = r * k * (1 + Math.random() * 0.6); g.beginPath(); g.arc(px + Math.cos(a) * d, pz + Math.sin(a) * d, Math.max(0.6, r * k * 0.3), 0, 7); g.fill(); }
      dirty = true;
    },
    flush() { if (dirty) { tex.needsUpdate = true; dirty = false; } },
  };
}

export function makePaint({ scene, camera, collide, groundAt, paintMap }) {
  // ---------- Stock in der Hand (an der Kamera) ----------
  const hand = new THREE.Group();
  const wood = new THREE.MeshLambertMaterial({ color: 0x6b4a2e });
  const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.02, 0.66, 8).rotateX(Math.PI / 2), wood);
  stick.position.z = -0.31;
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.12, 8).rotateX(Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x2c2420 }));
  grip.position.z = -0.02;
  const tipMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 8), tipMat);
  tip.position.z = -0.65;
  const fist = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8).scale(1, 0.9, 1.3), new THREE.MeshLambertMaterial({ color: 0xe2b896 }));
  fist.position.z = -0.02;
  hand.add(stick, grip, tip, fist);
  hand.scale.setScalar(0.8);
  camera.add(hand);
  if (!camera.parent) scene.add(camera);
  let kick = 0, charge = 0;

  // ---------- Materialien je Farbe ----------
  const blobTex = [11, 23, 37, 51].map((k) => texFrom(blobCanvas(k, false)));
  const dripTex = [7, 19, 29].map((k) => texFrom(blobCanvas(k, true)));
  const mats = new Map();
  const matFor = (hex, drip, i) => {
    const key = hex + (drip ? 'd' : 'b') + i;
    if (!mats.has(key)) mats.set(key, new THREE.MeshLambertMaterial({
      color: new THREE.Color(hex), map: drip ? dripTex[i % dripTex.length] : blobTex[i % blobTex.length], transparent: true, alphaTest: 0.4,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, emissive: new THREE.Color(hex).multiplyScalar(0.06),
    }));
    return mats.get(key);
  };
  const ballMats = new Map();
  const ballMat = (hex) => {
    if (!ballMats.has(hex)) ballMats.set(hex, new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(1.6) }));
    return ballMats.get(hex);
  };
  const trailMats = new Map();
  const trailMat = (hex) => {
    if (!trailMats.has(hex)) trailMats.set(hex, new THREE.MeshBasicMaterial({ color: new THREE.Color(hex), transparent: true, opacity: 0.35, depthWrite: false }));
    return trailMats.get(hex);
  };

  // ---------- Flecken ----------
  const decals = [];
  const addDecal = (m) => { m.renderOrder = 2; m.receiveShadow = true; scene.add(m); decals.push(m); if (decals.length > MAX_DECALS) { const o = decals.shift(); scene.remove(o); o.geometry.dispose(); } };
  /** auf dem Gelände: kleines Gitter, das der Höhe folgt */
  function groundDecal(p, hex, size) {
    const n = 6, g = new THREE.PlaneGeometry(size, size, n, n).rotateX(-Math.PI / 2).rotateY(Math.random() * 6.28);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = p.x + pos.getX(i), z = p.z + pos.getZ(i);
      const y = groundAt(x, z, p.y + 0.4);
      pos.setXYZ(i, x, (y ?? p.y) + 0.025, z);
    }
    g.computeVertexNormals();
    addDecal(new THREE.Mesh(g, matFor(hex, false, decals.length)));
  }
  const Zv = new THREE.Vector3(0, 0, 1), Up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion();
  /** flache Fläche (Wand, Dach): Ebene entlang der Normalen; an Wänden mit Rinnsalen nach unten */
  function planeDecal(p, normal, hex, size) {
    const wall = Math.abs(normal.y) < 0.5;
    const h = wall ? size * 2 : size;
    const g = new THREE.PlaneGeometry(size, h);
    if (wall) g.translate(0, -h / 4, 0);         // Fleck oben, Rinnsale darunter
    const m = new THREE.Mesh(g, matFor(hex, wall, decals.length));
    m.position.copy(p).addScaledVector(normal, 0.02);
    if (wall) {
      // Textur-oben = Welt-oben
      const x = new THREE.Vector3().crossVectors(Up, normal).normalize();
      const y = new THREE.Vector3().crossVectors(normal, x);
      m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, normal));
    } else {
      m.quaternion.copy(q.setFromUnitVectors(Zv, normal));
      m.rotateZ(Math.random() * 6.28);
    }
    addDecal(m);
  }

  // ---------- Spritzer ----------
  const dropMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 6, 4), new THREE.MeshBasicMaterial({ color: 0xffffff }), MAX_DROPS);
  dropMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  dropMesh.frustumCulled = false;
  dropMesh.count = 0;
  scene.add(dropMesh);
  const drops = [];
  const tmpM = new THREE.Matrix4(), tmpC = new THREE.Color(), tmpV = new THREE.Vector3(), tmpS = new THREE.Vector3();
  function burst(p, normal, hex, n = 14) {
    for (let i = 0; i < n; i++) {
      if (drops.length >= MAX_DROPS) drops.shift();
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(4).addScaledVector(normal, 2 + Math.random() * 3);
      drops.push({ p: p.clone().addScaledVector(normal, 0.05), v, t: 0, life: 0.35 + Math.random() * 0.4, r: 0.012 + Math.random() * 0.025, c: new THREE.Color(hex).multiplyScalar(1.3) });
    }
  }

  // ---------- Bälle ----------
  const balls = [];
  const ballGeo = new THREE.SphereGeometry(R, 12, 10), trailGeo = new THREE.SphereGeometry(R * 0.9, 8, 6);
  function fire(o, v, hex, owner) {
    const mesh = new THREE.Mesh(ballGeo, ballMat(hex));
    const trail = new THREE.Mesh(trailGeo, trailMat(hex));
    mesh.position.set(o[0], o[1], o[2]);
    trail.position.copy(mesh.position);
    scene.add(mesh, trail);
    balls.push({ mesh, trail, v: new THREE.Vector3(v[0], v[1], v[2]), t: 0, hex, owner });
  }

  const dir = new THREE.Vector3(), from = new THREE.Vector3(), aim = new THREE.Vector3();
  return {
    hand,
    set color(hex) { tipMat.color.set(hex).multiplyScalar(1.8); },
    set visible(b) { hand.visible = b; },
    set charging(k) { charge = k; },
    /** eigener Wurf: Start und Geschwindigkeit, damit sie verschickt werden können */
    shoot(hex, owner, spread = 0) {
      camera.updateMatrixWorld();
      camera.getWorldDirection(dir);
      tip.getWorldPosition(from);
      // auf einen Punkt 25 m vor der Bildmitte zielen, dazu etwas Bogen nach oben, damit es im Bogen fliegt
      aim.copy(camera.position).addScaledVector(dir, 25);
      dir.subVectors(aim, from).normalize();
      if (spread) dir.add(tmpV.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(spread)).normalize();
      const v = [dir.x * SPEED, dir.y * SPEED + 2.2, dir.z * SPEED];
      const o = [from.x, from.y, from.z];
      fire(o, v, hex, owner);
      kick = 1;
      return { o: o.map((x) => +x.toFixed(2)), v: v.map((x) => +x.toFixed(2)) };
    },
    fire,
    burst,
    groundDecal,
    planeDecal,
    /** bob: Schrittphase; targets: [{ id, hit(p) → 'head'|'body'|null }]; onHit(owner, id, zone, point, ballHex) */
    update(dt, bob, crouch, targets, onHit, onSplat) {
      kick = Math.max(0, kick - dt * 5);
      const sw = Math.sin(bob) * 0.01, up = Math.abs(Math.cos(bob)) * 0.012;
      hand.position.set(0.27 + sw - crouch * 0.02, -0.29 - up - kick * 0.03 + charge * 0.04, -0.2 + kick * 0.09 - charge * 0.05);
      hand.rotation.set(0.1 + kick * 0.5 - charge * 0.35, 0.06, -charge * 0.2);
      for (let i = balls.length - 1; i >= 0; i--) {
        const b = balls[i], p = b.mesh.position;
        b.t += dt;
        let gone = b.t > LIFE;
        const steps = 4, h = dt / steps;
        for (let s = 0; s < steps && !gone; s++) {
          const prev = p.clone();
          b.v.y -= DROP * h;
          p.addScaledVector(b.v, h);
          for (const t of targets) {
            if (t.id === b.owner) continue;
            const zone = t.hit(p);
            if (zone) { onHit(b.owner, t.id, zone, p.clone(), b.hex, b.v.clone()); burst(p, tmpV.copy(b.v).normalize().negate(), b.hex, 10); gone = true; break; }
          }
          if (gone) break;
          const c = collide(prev, p);
          if (c) {
            p.copy(c.point);
            burst(p, c.normal, b.hex);
            if (c.kind === 'ground') { groundDecal(p, b.hex, 0.75 + Math.random() * 0.35); paintMap?.mark(p.x, p.z, b.hex, 0.35); }
            else if (c.kind === 'soft') { /* Laub: schluckt den Ball */ }
            else planeDecal(p, c.normal, b.hex, 0.6 + Math.random() * 0.3);
            onSplat?.(p.clone());
            gone = true;
          }
        }
        // Schweif: gestreckte Kugel hinter dem Ball, in Flugrichtung
        b.trail.position.copy(p).addScaledVector(tmpV.copy(b.v).normalize(), -0.12);
        b.trail.quaternion.setFromUnitVectors(Up, tmpV);
        b.trail.scale.set(0.8, 3.2, 0.8);
        if (gone) { scene.remove(b.mesh, b.trail); balls.splice(i, 1); }
      }
      // Spritzer fallen
      let n = 0;
      for (let i = drops.length - 1; i >= 0; i--) {
        const d = drops[i];
        d.t += dt;
        d.v.y -= 14 * dt;
        d.p.addScaledVector(d.v, dt);
        if (d.t > d.life) { drops.splice(i, 1); continue; }
      }
      for (const d of drops) {
        const k = 1 - d.t / d.life;
        tmpM.compose(d.p, q.identity(), tmpS.setScalar(d.r * (0.4 + k * 0.6)));
        dropMesh.setMatrixAt(n, tmpM);
        dropMesh.setColorAt(n, d.c);
        n++;
      }
      dropMesh.count = n;
      dropMesh.instanceMatrix.needsUpdate = true;
      if (dropMesh.instanceColor) dropMesh.instanceColor.needsUpdate = true;
    },
  };
}
