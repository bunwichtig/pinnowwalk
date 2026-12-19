// Farbstock: ein Stock in der Hand schießt rote Farbbälle. Bälle fliegen in einem flachen Bogen,
// treffen Figuren (nur die eigenen Bälle werden geprüft, der Gastgeber zählt) und hinterlassen rote Flecken.
import * as THREE from 'three';

const SPEED = 34, DROP = 5, LIFE = 2.6, R = 0.08, HIT_R = 0.38, BODY = 1.85, MAX_SPLATS = 220;

function blobTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.beginPath(); g.arc(64, 64, 34, 0, 7); g.fill();
  for (let i = 0; i < 16; i++) {
    const a = Math.random() * 7, r = 30 + Math.random() * 26, s = 4 + Math.random() * 10;
    g.beginPath(); g.arc(64 + Math.cos(a) * r, 64 + Math.sin(a) * r, s, 0, 7); g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  return t;
}

export function makePaint({ scene, camera, groundAt, blocked }) {
  // ---------- Stock in der Hand (hängt an der Kamera) ----------
  const hand = new THREE.Group();
  const wood = new THREE.MeshLambertMaterial({ color: 0x6b4a2e });
  const stickGeo = new THREE.CylinderGeometry(0.014, 0.02, 0.62, 7).rotateX(Math.PI / 2);
  const stick = new THREE.Mesh(stickGeo, wood);
  stick.position.z = -0.31;
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.022, 6, 4), wood);
  knot.position.set(0.006, 0.004, -0.42);
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.03, 10, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 0.15, 0.12), fog: false }));
  tip.position.z = -0.63;
  hand.add(stick, knot, tip);
  hand.position.set(0.24, -0.25, -0.2);
  hand.scale.setScalar(0.8);
  hand.rotation.set(0.12, 0.08, 0);
  hand.traverse((o) => { o.renderOrder = 5; });
  camera.add(hand);
  if (!camera.parent) scene.add(camera);
  let kick = 0;

  // ---------- Bälle und Flecken ----------
  const ballGeo = new THREE.SphereGeometry(R, 10, 8);
  const ballMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 0.08, 0.06) });
  const balls = [];
  const splatMat = new THREE.MeshLambertMaterial({ color: 0xc4110c, map: blobTexture(), transparent: true, alphaTest: 0.3, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  const splatGeo = new THREE.PlaneGeometry(1, 1);
  const splats = [];
  const tmp = new THREE.Vector3(), q = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1);
  function splat(pos, normal, size = 0.55) {
    const m = new THREE.Mesh(splatGeo, splatMat);
    m.position.copy(pos).addScaledVector(normal, 0.02);
    m.quaternion.copy(q.setFromUnitVectors(Z, normal));
    m.rotateZ(Math.random() * 6.28);
    m.scale.setScalar(size * (0.8 + Math.random() * 0.5));
    m.receiveShadow = true;
    scene.add(m);
    splats.push(m);
    if (splats.length > MAX_SPLATS) scene.remove(splats.shift());
  }

  /** Ball abfeuern. mine = eigener Ball (nur der prüft Treffer). */
  function fire(o, v, mine) {
    const mesh = new THREE.Mesh(ballGeo, ballMat);
    mesh.position.set(o[0], o[1], o[2]);
    scene.add(mesh);
    balls.push({ mesh, v: new THREE.Vector3(v[0], v[1], v[2]), t: 0, mine });
  }
  /** Schuss aus dem eigenen Stock: liefert Start und Geschwindigkeit, damit sie verschickt werden können. */
  const dir = new THREE.Vector3(), from = new THREE.Vector3();
  function shoot() {
    camera.updateMatrixWorld();
    camera.getWorldDirection(dir);
    tip.getWorldPosition(from);
    // auf die Bildmitte zielen: Richtung von der Stockspitze zu einem Punkt 30 m vor der Kamera
    const aim = tmp.copy(camera.position).addScaledVector(dir, 30);
    dir.subVectors(aim, from).normalize();
    const o = [from.x, from.y, from.z], v = [dir.x * SPEED, dir.y * SPEED + 1.2, dir.z * SPEED];
    fire(o, v, true);
    kick = 1;
    return { o: o.map((x) => +x.toFixed(2)), v: v.map((x) => +x.toFixed(2)) };
  }

  return {
    shoot,
    fire: (o, v) => fire(o, v, false),
    set visible(b) { hand.visible = b; },
    /** targets: [{ id, x, y (Fuß), z }], onHit(id) für eigene Treffer */
    update(dt, bob, targets, onHit) {
      kick = Math.max(0, kick - dt * 6);
      hand.position.set(0.24 + Math.sin(bob) * 0.008, -0.25 - Math.abs(Math.cos(bob)) * 0.01 - kick * 0.02, -0.2 + kick * 0.07);
      hand.rotation.x = 0.12 + kick * 0.25;
      for (let i = balls.length - 1; i >= 0; i--) {
        const b = balls[i], p = b.mesh.position;
        b.t += dt;
        const steps = 3, h = dt / steps;
        let gone = b.t > LIFE;
        for (let s = 0; s < steps && !gone; s++) {
          b.v.y -= DROP * h;
          p.addScaledVector(b.v, h);
          if (b.mine) for (const t of targets) {
            const dy = p.y - t.y;
            if (dy < 0 || dy > BODY) continue;
            if (Math.hypot(p.x - t.x, p.z - t.z) < HIT_R) { onHit(t.id); gone = true; break; }
          }
          if (gone) break;
          const g = groundAt(p.x, p.z);
          if (g != null && p.y <= g) { p.y = g; splat(p.clone(), new THREE.Vector3(0, 1, 0)); gone = true; break; }
          if (blocked(p.x, p.y, p.z)) { p.addScaledVector(b.v, -h); splat(p.clone(), tmp.copy(b.v).negate().setY(0).normalize()); gone = true; break; }
        }
        if (gone) { scene.remove(b.mesh); balls.splice(i, 1); }
      }
    },
  };
}
