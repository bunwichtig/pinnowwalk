// Zusammen laufen: Raum + Passwort wie bei BombRe. Die Browser verbinden sich direkt (WebRTC über PeerJS),
// kein eigener Server. Der Gastgeber reicht die Positionen an alle weiter (bis 6 Leute).
// Zum Testen in zwei Tabs ohne Netz: ?local an die Adresse hängen (BroadcastChannel).
import * as THREE from 'three';

const PREFIX = 'pinnowwalk-dorf-v1-';
const LOCAL = new URLSearchParams(location.search).has('local');
const COLORS = ['#ff9b3d', '#3da5ff', '#e8487c', '#6fd16a', '#b27cff', '#ffd23d'];
const SEND_HZ = 15;

const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
async function hashPw(room, pw) {
  const text = 'pinnowwalk|' + room + '|' + pw;
  if (crypto?.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 2166136261;
  for (const c of text) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return 'f' + (h >>> 0).toString(16);
}

// ---------- Verbindung (gleiches Muster wie BombRe) ----------
function wrap(c) {
  const conn = { send: (o) => { if (c.open) c.send(o); }, close: () => c.close(), onData: null, onClose: null };
  c.on('data', (d) => conn.onData?.(d));
  c.on('close', () => conn.onClose?.());
  c.on('error', () => conn.onClose?.());
  return conn;
}
function loadPeer() {
  if (window.Peer || LOCAL) return Promise.resolve();
  return new Promise((ok, bad) => {
    const s = document.createElement('script');
    s.src = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';
    s.onload = ok; s.onerror = () => bad(new Error('Netzwerk-Bibliothek konnte nicht geladen werden.'));
    document.head.append(s);
  });
}
const Net = {
  async host(room, onConn) {
    if (LOCAL) return localHost(room, onConn);
    await loadPeer();
    return new Promise((resolve, reject) => {
      const peer = new Peer(PREFIX + room);
      peer.on('open', () => resolve({ close: () => peer.destroy() }));
      peer.on('connection', (c) => c.on('open', () => onConn(wrap(c))));
      peer.on('error', (e) => reject(new Error(e.type === 'unavailable-id' ? 'Diesen Raum gibt es schon. Tritt bei oder wähle einen anderen Namen.' : 'Verbindungsfehler: ' + e.type)));
    });
  },
  async join(room) {
    if (LOCAL) return localJoin(room);
    await loadPeer();
    return new Promise((resolve, reject) => {
      const peer = new Peer();
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; peer.destroy(); reject(new Error('Keine Antwort vom Gastgeber.')); } }, 15000);
      peer.on('open', () => {
        const c = peer.connect(PREFIX + room, { reliable: true });
        c.on('open', () => {
          if (done) return; done = true; clearTimeout(timer);
          const conn = wrap(c);
          const close = conn.close; conn.close = () => { close(); peer.destroy(); };
          resolve(conn);
        });
      });
      peer.on('error', (e) => {
        if (done) return; done = true; clearTimeout(timer); peer.destroy();
        reject(new Error(e.type === 'peer-unavailable' ? 'Diesen Raum gibt es nicht. Prüfe den Raumnamen.' : 'Verbindungsfehler: ' + e.type));
      });
    });
  },
};
function localHost(room, onConn) {
  const bc = new BroadcastChannel('pw-' + room), conns = new Map();
  bc.onmessage = ({ data: m }) => {
    if (m.to !== 'host') return;
    if (m.hello) {
      const conn = { send: (o) => bc.postMessage({ to: m.from, d: o }), close: () => { bc.postMessage({ to: m.from, bye: 1 }); conns.delete(m.from); }, onData: null, onClose: null };
      conns.set(m.from, conn); onConn(conn);
      bc.postMessage({ to: m.from, ok: 1 });
    } else if (m.bye) { const c = conns.get(m.from); conns.delete(m.from); c?.onClose?.(); }
    else conns.get(m.from)?.onData?.(m.d);
  };
  return { close: () => { for (const [id] of conns) bc.postMessage({ to: id, bye: 1 }); bc.close(); } };
}
function localJoin(room) {
  return new Promise((resolve, reject) => {
    const bc = new BroadcastChannel('pw-' + room), me = Math.random().toString(36).slice(2);
    const conn = { send: (o) => bc.postMessage({ to: 'host', from: me, d: o }), close: () => { bc.postMessage({ to: 'host', from: me, bye: 1 }); bc.close(); }, onData: null, onClose: null };
    const timer = setTimeout(() => { bc.close(); reject(new Error('Diesen Raum gibt es nicht. Prüfe den Raumnamen.')); }, 1500);
    bc.onmessage = ({ data: m }) => {
      if (m.to !== me) return;
      if (m.ok) { clearTimeout(timer); resolve(conn); }
      else if (m.bye) conn.onClose?.();
      else conn.onData?.(m.d);
    };
    bc.postMessage({ to: 'host', from: me, hello: 1 });
  });
}

// ---------- Figur der anderen ----------
function nameTag(text, color) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = '600 30px system-ui, sans-serif';
  const w = Math.min(248, g.measureText(text).width + 28);
  g.fillStyle = 'rgba(20,26,30,0.75)';
  g.beginPath(); g.roundRect((256 - w) / 2, 8, w, 46, 23); g.fill();
  g.fillStyle = color; g.beginPath(); g.arc((256 - w) / 2 + 16, 31, 6, 0, 7); g.fill();
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 128 + 6, 32, 220);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, fog: false, transparent: true }));
  s.scale.set(1.6, 0.4, 1);
  s.renderOrder = 10;
  return s;
}
function makeAvatar(name, color) {
  const root = new THREE.Group();
  const col = new THREE.Color(color);
  const cloth = new THREE.MeshLambertMaterial({ color: col });
  const dark = new THREE.MeshLambertMaterial({ color: col.clone().multiplyScalar(0.45) });
  const skin = new THREE.MeshLambertMaterial({ color: 0xe0b896 });
  const body = new THREE.Group();
  root.add(body);
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.5, 4, 10), cloth);
  torso.position.y = 1.15;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 10), skin);
  head.position.y = 1.62;
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.158, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), dark);
  cap.position.y = 1.64;
  const brim = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.02, 0.14), dark);
  brim.position.set(0, 1.65, -0.16);
  const legs = [-1, 1].map((s) => {
    const leg = new THREE.Group();
    leg.position.set(s * 0.1, 0.85, 0);
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.62, 3, 8), dark);
    m.position.y = -0.4;
    leg.add(m);
    return leg;
  });
  const arms = [-1, 1].map((s) => {
    const arm = new THREE.Group();
    arm.position.set(s * 0.27, 1.38, 0);
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.5, 3, 8), cloth);
    m.position.y = -0.3;
    arm.add(m);
    return arm;
  });
  body.add(torso, head, cap, brim, ...legs, ...arms);
  body.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  const tag = nameTag(name, color);
  tag.position.y = 2.15;
  root.add(tag);
  return { root, body, legs, arms, head, tag, phase: 0 };
}

// ---------- Ablauf ----------
/**
 * scene: THREE.Scene; me(): { x, y, z (Fußhöhe), yaw, pitch, fly }; getMood(), setMood(i); teleport(x, z, yaw); say(text)
 */
export function setupTogether({ scene, me, getMood, setMood, teleport }) {
  const $ = (id) => document.getElementById(id);
  const S = { role: null, conn: null, host: null, conns: new Map(), id: 0, name: '', others: new Map(), nextId: 1, pwHash: '', sendT: 0, mood: -1 };
  const status = (t) => { $('mp-status').textContent = t; };
  try { $('mp-name').value = localStorage.getItem('pinnow-name') || ''; } catch { /* egal */ }
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('raum')) $('mp-room').value = h.get('raum');

  function form() {
    const name = $('mp-name').value.trim().slice(0, 20) || 'Gast';
    const roomName = $('mp-room').value.trim(), pw = $('mp-pw').value;
    if (!roomName) throw new Error('Bitte einen Raumnamen eingeben.');
    try { localStorage.setItem('pinnow-name', name); } catch { /* egal */ }
    return { name, room: slug(roomName), roomName, pw };
  }

  // Spieler im Raum (beim Gastgeber die Liste, bei allen die Figuren)
  function upsert(id, name, color) {
    let o = S.others.get(id);
    if (!o) {
      o = { name, color, av: makeAvatar(name, color), pos: new THREE.Vector3(), target: new THREE.Vector3(), yaw: 0, tyaw: 0, speed: 0, seen: false };
      scene.add(o.av.root);
      S.others.set(id, o);
      renderList();
    }
    return o;
  }
  function drop(id) {
    const o = S.others.get(id);
    if (!o) return;
    scene.remove(o.av.root);
    S.others.delete(id);
    renderList();
  }
  function renderList() {
    const esc = (t) => String(t).replace(/[<>&"]/g, '');
    const rows = [[`${S.name} (du)${S.role === 'host' ? ' · Gastgeber' : ''}`, COLORS[S.id % COLORS.length]]].concat([...S.others.values()].map((o) => [o.name, o.color]));
    $('mp-list').innerHTML = S.role ? rows.map(([n, c]) => `<li><span style="background:${c}"></span>${esc(n)}</li>`).join('') : '';
    $('btn-together').classList.toggle('on', !!S.role);
    $('btn-together').textContent = S.role ? `👥 ${S.others.size + 1}` : '👥 Zusammen';
  }
  function onPos(m) {
    if (m.id === S.id) return;
    const o = upsert(m.id, m.name, m.color);
    o.target.set(m.x, m.y, m.z);
    o.tyaw = m.yaw;
    o.fly = m.fly;
    if (!o.seen) { o.pos.copy(o.target); o.yaw = m.yaw; o.seen = true; }
    o.last = performance.now();
  }
  function onMood(m) { if (m.mood !== getMood()) { S.mood = m.mood; setMood(m.mood); } }
  const broadcast = (m, except) => { for (const [id, c] of S.conns) if (id !== except) c.send(m); };

  // Gastgeber
  async function create() {
    const f = form();
    status('Erstelle Raum …');
    S.pwHash = await hashPw(f.room, f.pw);
    S.host = await Net.host(f.room, (conn) => {
      let pid = 0;
      conn.onData = (m) => {
        if (m.t === 'join') {
          if (m.pw !== S.pwHash) { conn.send({ t: 'reject', reason: 'Falsches Passwort.' }); setTimeout(() => conn.close(), 300); return; }
          if (S.conns.size >= 5) { conn.send({ t: 'reject', reason: 'Der Raum ist voll (6 Leute).' }); setTimeout(() => conn.close(), 300); return; }
          pid = S.nextId++;
          S.conns.set(pid, conn);
          conn.send({ t: 'welcome', id: pid, mood: getMood() });
          upsert(pid, String(m.name).slice(0, 20), COLORS[pid % COLORS.length]);
          status(`${String(m.name).slice(0, 20)} ist da.`);
        } else if (!pid) return;
        else if (m.t === 'pos') { m.id = pid; m.color = COLORS[pid % COLORS.length]; m.name = S.others.get(pid)?.name ?? '?'; onPos(m); broadcast(m, pid); }
        else if (m.t === 'mood') { onMood(m); broadcast(m, pid); }
        else if (m.t === 'come') come(m);
      };
      conn.onClose = () => {
        if (!pid) return;
        const n = S.others.get(pid)?.name;
        S.conns.delete(pid); drop(pid);
        broadcast({ t: 'bye', id: pid });
        status(`${n ?? 'Jemand'} ist gegangen.`);
      };
    });
    S.role = 'host'; S.id = 0; S.name = f.name;
    location.hash = 'raum=' + encodeURIComponent(f.roomName);
    status(`Raum „${f.roomName}“ ist offen. Die andere Person gibt denselben Raumnamen und dasselbe Passwort ein und tritt bei.`);
    renderList();
  }
  // Gast
  async function join() {
    const f = form();
    status('Verbinde …');
    const conn = await Net.join(f.room);
    const pw = await hashPw(f.room, f.pw);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Keine Antwort vom Gastgeber.')), 10000);
      conn.onData = (m) => {
        if (m.t === 'reject') { clearTimeout(timer); reject(new Error(m.reason)); }
        if (m.t === 'welcome') { clearTimeout(timer); S.id = m.id; onMood(m); resolve(); }
      };
      conn.onClose = () => { clearTimeout(timer); reject(new Error('Verbindung getrennt.')); };
      conn.send({ t: 'join', name: f.name, pw });
    }).catch((e) => { conn.close(); throw e; });
    S.role = 'guest'; S.conn = conn; S.name = f.name;
    conn.onData = (m) => {
      if (m.t === 'pos') onPos(m);
      else if (m.t === 'mood') onMood(m);
      else if (m.t === 'bye') drop(m.id);
      else if (m.t === 'come') come(m);
    };
    conn.onClose = () => { leave(); status('Der Gastgeber hat den Raum geschlossen.'); };
    location.hash = 'raum=' + encodeURIComponent(f.roomName);
    status(`Verbunden mit „${f.roomName}“.`);
    renderList();
  }
  function leave() {
    S.host?.close(); S.conn?.close();
    for (const id of [...S.others.keys()]) drop(id);
    S.conns.clear();
    Object.assign(S, { role: null, conn: null, host: null });
    renderList();
    status('Nicht verbunden.');
  }
  // „Zu mir holen“ / „Zu … gehen“: einfach neben die andere Person springen
  function come(m) { if (m.to === S.id) teleport(m.x + 1.2, m.z + 1.2, m.yaw); }
  function goTo() {
    const first = [...S.others.values()][0];
    if (!first) return status('Noch niemand da.');
    teleport(first.target.x + 1.2, first.target.z + 1.2, first.tyaw);
  }

  const run = (fn) => async () => {
    $('mp-create').disabled = $('mp-join').disabled = true;
    try { await fn(); } catch (e) { status(e.message); leave(); status(e.message); }
    $('mp-create').disabled = $('mp-join').disabled = false;
    showButtons();
  };
  const showButtons = () => {
    $('mp-form').classList.toggle('hidden', !!S.role);
    $('mp-live').classList.toggle('hidden', !S.role);
  };
  $('mp-create').onclick = run(create);
  $('mp-join').onclick = run(join);
  $('mp-leave').onclick = () => { leave(); showButtons(); };
  $('mp-goto').onclick = goTo;
  $('btn-together').onclick = () => { $('together').classList.toggle('hidden'); document.exitPointerLock?.(); };
  $('mp-close').onclick = () => $('together').classList.add('hidden');
  addEventListener('beforeunload', () => leave());
  showButtons();

  return {
    get active() { return !!S.role; },
    /** für die kleine Karte */
    dots() { return [...S.others.values()].map((o) => ({ x: o.pos.x, z: o.pos.z, color: o.color })); },
    /** jedes Bild: eigene Lage senden, die anderen weich nachführen und laufen lassen */
    update(dt, now) {
      if (!S.role) return;
      const mood = getMood();
      if (mood !== S.mood) {
        S.mood = mood;
        const m = { t: 'mood', mood };
        if (S.role === 'host') broadcast(m); else S.conn.send(m);
      }
      S.sendT += dt;
      if (S.sendT > 1 / SEND_HZ) {
        S.sendT = 0;
        const p = me();
        const m = { t: 'pos', x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), yaw: +p.yaw.toFixed(3), fly: p.fly };
        if (S.role === 'host') broadcast({ ...m, id: 0, name: S.name, color: COLORS[0] });
        else S.conn.send(m);
      }
      for (const o of S.others.values()) {
        const before = o.pos.clone();
        o.pos.lerp(o.target, 1 - Math.exp(-10 * dt));
        let dy = o.tyaw - o.yaw;
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        o.yaw += dy * (1 - Math.exp(-10 * dt));
        const sp = dt ? Math.hypot(o.pos.x - before.x, o.pos.z - before.z) / dt : 0;
        o.speed = THREE.MathUtils.damp(o.speed, sp, 8, dt);
        const a = o.av;
        a.root.position.copy(o.pos);
        a.root.rotation.y = o.yaw;
        // Gehen: Beine und Arme pendeln je nach Tempo, beim Fliegen hängen sie still
        const k = o.fly ? 0 : Math.min(1, o.speed / 3);
        a.phase += (o.fly ? 0 : o.speed) * dt * 2.8;
        const sw = Math.sin(a.phase) * 0.7 * k;
        a.legs[0].rotation.x = sw; a.legs[1].rotation.x = -sw;
        a.arms[0].rotation.x = -sw * 0.8; a.arms[1].rotation.x = sw * 0.8;
        a.body.position.y = Math.abs(Math.cos(a.phase)) * 0.05 * k;
        // still stehende Figur blendet nach 10 s ohne Nachricht den Namen grau
        a.tag.material.opacity = now - o.last > 10000 ? 0.4 : 1;
      }
    },
  };
}
