// Zusammen laufen, aufgebaut wie BombRe: Startbildschirm (Name, Farbe, Raum, Passwort, Würfel) → Lobby
// (Mitspieler, Einladungslink, Startpunkt und Stimmung, Name/Farbe ändern) → der Gastgeber drückt „Losgehen“ für alle.
// Die Browser verbinden sich direkt (WebRTC über PeerJS), kein eigener Server. Der Browser des Erstellers ist der
// Gastgeber: er verwaltet die Lobby und reicht die Positionen an alle weiter, sein Tab muss offen bleiben.
// Zum Testen in zwei Tabs ohne Netz: ?local an die Adresse hängen (BroadcastChannel).
import * as THREE from 'three';

const PREFIX = 'pinnowwalk-dorf-v1-';
const LOCAL = new URLSearchParams(location.search).has('local');
const MAX = 6, SEND_HZ = 15;
export const COLORS = [
  { hex: '#ff9b3d', name: 'Orange' }, { hex: '#3da5ff', name: 'Blau' }, { hex: '#e8487c', name: 'Pink' },
  { hex: '#6fd16a', name: 'Grün' }, { hex: '#b27cff', name: 'Lila' }, { hex: '#ffd23d', name: 'Gelb' },
];
const NAMES = ['Kranich', 'Reiher', 'Haubentaucher', 'Fischotter', 'Kiefer', 'Seerose', 'Eisvogel', 'Dachs', 'Igel', 'Specht',
  'Moorfrosch', 'Libelle', 'Bussard', 'Rotmilan', 'Schwan', 'Hecht', 'Zander', 'Biber', 'Fuchs', 'Uhu'];
const ROOMS = ['Dorfrunde', 'Seeblick', 'Feierabend', 'Bushaltestelle', 'Gartentor', 'Kieferneck', 'Dorfstraße', 'Abendspaziergang',
  'Pinnower Runde', 'Godern', 'Sonntagsrunde', 'Nachbarn', 'Lattenzaun', 'Laternenlicht', 'Morgennebel', 'Wäscheleine'];
export const SPAWNS = [['terrasse', 'Terrasse'], ['strasse', 'Dorfstraße'], ['haltestelle', 'Bushaltestelle']];

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const rndInt = (n) => { try { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; } catch { return Math.floor(Math.random() * n); } };
const randomPw = () => { let d = '', l = ''; for (let i = 0; i < 3; i++) { d += rndInt(10); l += 'abcdefghijklmnopqrstuvwxyz'[rndInt(26)]; } return d + '.' + l; };
const store = {
  get(k) { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* gesperrt */ } },
};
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
// Passwort im Link als Hex, damit es Apps übersteht, die Links umschreiben
const pwToHex = (pw) => [...new TextEncoder().encode(pw)].map((b) => b.toString(16).padStart(2, '0')).join('');
function hexToPw(hex) {
  hex = (hex || '').toLowerCase();
  if (!/^([0-9a-f]{2})+$/.test(hex)) return '';
  try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)))); } catch { return ''; }
}

// ---------- Verbindung ----------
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
      peer.on('error', (e) => reject(new Error(e.type === 'unavailable-id' ? 'Diesen Raum gibt es schon. Wähle einen anderen Namen oder tritt bei.' : 'Verbindungsfehler: ' + e.type)));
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
        reject(new Error(e.type === 'peer-unavailable' ? 'Diesen Raum gibt es nicht (mehr). Prüfe den Raumnamen.' : 'Verbindungsfehler: ' + e.type));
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
    const timer = setTimeout(() => { bc.close(); reject(new Error('Diesen Raum gibt es nicht (mehr). Prüfe den Raumnamen.')); }, 1500);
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
  const w = Math.min(248, g.measureText(text).width + 40);
  g.fillStyle = 'rgba(20,26,30,0.75)';
  g.beginPath(); g.roundRect((256 - w) / 2, 8, w, 46, 23); g.fill();
  g.fillStyle = color; g.beginPath(); g.arc((256 - w) / 2 + 18, 31, 7, 0, 7); g.fill();
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 128 + 8, 32, 210);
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
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.03, 6, 4), skin);
  nose.position.set(0, 1.6, -0.15);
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
    if (s > 0) {
      const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.02, 0.62, 6), new THREE.MeshLambertMaterial({ color: 0x6b4a2e }));
      stick.rotation.x = Math.PI / 2; stick.position.set(0, -0.56, -0.24);
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(2, 0.1, 0.1) }));
      tip.position.set(0, -0.56, -0.55);
      arm.add(stick, tip);
    }
    return arm;
  });
  body.add(torso, head, cap, brim, nose, ...legs, ...arms);
  body.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  const tag = nameTag(name, color);
  tag.position.y = 2.15;
  root.add(tag);
  return { root, body, legs, arms, tag, phase: 0 };
}

// ---------- Ablauf ----------
/**
 * scene; me(): { x, y (Fußhöhe), z, yaw, fly }; getMood(), setMood(i);
 * start(spawn, slot): an den Startpunkt stellen und das Startfenster schließen; teleport(x, z, yaw)
 * onShot(o, v): Ball eines anderen zeigen; onKilled(by, target, byName, targetName, meIsTarget)
 */
export function setupTogether({ scene, me, getMood, setMood, start, teleport, onShot, onKilled }) {
  const S = {
    role: null, conn: null, host: null, conns: new Map(), id: 0, phase: 'pre', room: '', roomName: '', pw: '', pwHash: '',
    roster: [], settings: { spawn: 'terrasse', mood: getMood() }, figures: new Map(), sendT: 0, mood: -1, nextId: 1,
    name: store.get('pinnow-name') || NAMES[rndInt(NAMES.length)], color: Math.max(0, COLORS.findIndex((c) => c.hex === store.get('pinnow-farbe'))),
  };
  const msg = (id, t) => { $(id).textContent = t; };

  // ---------- Startbildschirm ----------
  $('in-name').value = S.name;
  $('in-room').value = store.get('pinnow-raum') || ROOMS[rndInt(ROOMS.length)];
  $('in-pass').value = store.get('pinnow-pass') || randomPw();
  function swatches(el, taken, pick) {
    el.innerHTML = COLORS.map((c, i) => `<button type="button" class="sw${i === S.color ? ' on' : ''}" data-i="${i}" style="background:${c.hex}" title="${c.name}${taken.has(i) ? ' (vergeben)' : ''}" ${taken.has(i) ? 'disabled' : ''}></button>`).join('');
    el.querySelectorAll('.sw').forEach((b) => { b.onclick = () => pick(+b.dataset.i); });
  }
  const preColors = () => swatches($('in-colors'), new Set(), (i) => { S.color = i; store.set('pinnow-farbe', COLORS[i].hex); preColors(); });
  preColors();
  $('btn-random').onclick = () => {
    $('in-name').value = NAMES[rndInt(NAMES.length)];
    $('in-room').value = ROOMS[rndInt(ROOMS.length)];
    $('in-pass').value = randomPw();
  };
  function form() {
    const name = $('in-name').value.trim().slice(0, 16) || NAMES[rndInt(NAMES.length)];
    const roomName = $('in-room').value.trim().slice(0, 30), pw = $('in-pass').value;
    if (!slug(roomName)) throw new Error('Bitte einen Raumnamen eingeben.');
    store.set('pinnow-name', name); store.set('pinnow-raum', roomName); store.set('pinnow-pass', pw);
    S.name = name; S.roomName = roomName; S.room = slug(roomName); S.pw = pw;
    return S;
  }

  // Mit Einladungslink geöffnet: Raum und Passwort eintragen, Link aus der Adresszeile nehmen, Farbe noch wählen lassen
  (function readInvite() {
    const h = new URLSearchParams(location.hash.slice(1));
    const roomName = (h.get('raum') || '').trim().slice(0, 30);
    if (!slug(roomName)) return;
    const pw = hexToPw(h.get('pwx')) || '';
    $('in-room').value = roomName;
    $('in-pass').value = pw;
    history.replaceState(null, '', location.pathname + location.search);
    document.body.classList.add('invited');
    msg('start-msg', `Du bist in den Raum „${roomName}“ eingeladen. Such dir Namen und Farbe aus und drück „Beitreten“.` + (pw ? '' : ' Das Passwort bekommst du vom Gastgeber.'));
  })();

  // ---------- Lobby ----------
  const taken = (except) => new Set(S.roster.filter((p) => p.id !== except).map((p) => p.color));
  function renderLobby() {
    const meP = S.roster.find((p) => p.id === S.id);
    $('lobby-room').textContent = '„' + S.roomName + '“';
    $('lobby-players').innerHTML = S.roster.map((p) => `<li><span class="dot" style="background:${COLORS[p.color].hex}"></span>${esc(p.name)}${p.id === S.id ? ' <i>(du)</i>' : ''}${p.id === 0 ? ' <b>· Gastgeber</b>' : ''}${p.k || p.d ? ` <span class="sc">🎯 ${p.k || 0} · ✖ ${p.d || 0}</span>` : ''}</li>`).join('')
      + (S.roster.length < 2 ? '<li class="wait">Warte auf Mitspieler … Schick den Einladungslink.</li>' : '');
    if (meP) swatches($('lobby-colors'), taken(S.id), (i) => profile({ color: i }));
    const host = S.role === 'host';
    $('lobby-settings').querySelectorAll('select').forEach((s) => (s.disabled = !host));
    $('set-spawn').value = S.settings.spawn;
    $('set-mood').value = S.settings.mood;
    const playing = S.phase === 'play';
    $('btn-go').textContent = playing ? 'Weiterlaufen' : host ? 'Losgehen für alle' : 'Warte auf den Gastgeber …';
    $('btn-go').disabled = !playing && !host;
    $('lobby-note').textContent = playing ? 'Ihr seid schon unterwegs.' : host ? 'Du bist Gastgeber. Lass diesen Tab offen, solange ihr lauft.' : 'Der Gastgeber startet den Spaziergang für alle.';
    $('btn-together').classList.add('on');
    $('btn-together').textContent = `👥 ${S.roster.length}`;
    updateInvite();
    renderScores();
  }
  function inviteLink() {
    const p = new URLSearchParams({ raum: S.roomName });
    if ($('inv-pw').checked && S.pw) p.set('pwx', pwToHex(S.pw));
    return location.origin + location.pathname + (LOCAL ? '?local' : '') + '#' + p.toString();
  }
  function updateInvite() {
    $('inv-link').value = inviteLink();
    msg('inv-msg', $('inv-pw').checked ? 'Der Link enthält das Passwort. Wer ihn öffnet, wählt nur noch Name und Farbe.' : 'Ohne Passwort im Link: Sag das Passwort separat.');
  }
  $('inv-pw').onchange = updateInvite;
  $('btn-copy').onclick = async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(inviteLink()); ok = true; } catch { $('inv-link').select(); try { ok = document.execCommand('copy'); } catch { /* nichts */ } }
    $('btn-copy').textContent = ok ? 'Kopiert ✓' : 'Markiert';
    setTimeout(() => ($('btn-copy').textContent = 'Kopieren'), 2000);
  };
  if (navigator.share) {
    $('btn-share').classList.remove('hidden');
    $('btn-share').onclick = () => navigator.share({ title: 'Pinnow Walk', text: `Lauf mit mir durch Pinnow, Raum „${S.roomName}“:`, url: inviteLink() }).catch(() => {});
  }
  $('lobby-name-form').onsubmit = (e) => { e.preventDefault(); const n = $('lobby-name').value.trim().slice(0, 16); if (n) { store.set('pinnow-name', n); profile({ name: n }); } };

  const show = (view) => {
    $('view-pre').classList.toggle('hidden', view !== 'pre');
    $('view-lobby').classList.toggle('hidden', view !== 'lobby');
  };

  // ---------- Gastgeber ----------
  function hostRoster() {
    const m = { t: 'roster', list: S.roster, phase: S.phase, settings: S.settings };
    broadcast(m);
    renderLobby();
    syncFigures();
  }
  const broadcast = (m, except) => { for (const [id, c] of S.conns) if (id !== except) c.send(m); };
  function freeColor(want, except) {
    const t = taken(except);
    if (!t.has(want)) return want;
    for (let i = 0; i < COLORS.length; i++) if (!t.has(i)) return i;
    return want;
  }
  async function create() {
    form();
    msg('start-msg', 'Erstelle Raum …');
    S.pwHash = await hashPw(S.room, S.pw);
    S.host = await Net.host(S.room, (conn) => {
      let pid = 0;
      conn.onData = (m) => {
        if (m.t === 'join') {
          if (m.pw !== S.pwHash) { conn.send({ t: 'reject', reason: 'Falsches Passwort.' }); setTimeout(() => conn.close(), 300); return; }
          if (S.roster.length >= MAX) { conn.send({ t: 'reject', reason: `Der Raum ist voll (${MAX} Leute).` }); setTimeout(() => conn.close(), 300); return; }
          pid = S.nextId++;
          S.conns.set(pid, conn);
          S.roster.push({ id: pid, name: String(m.name).slice(0, 16) || 'Gast', color: freeColor(m.color | 0, pid), k: 0, d: 0 });
          conn.send({ t: 'welcome', id: pid });
          hostRoster();
          return;
        }
        if (!pid) return;
        if (m.t === 'prof') {
          const p = S.roster.find((q) => q.id === pid);
          if (m.name) p.name = String(m.name).slice(0, 16);
          if (m.color != null && !taken(pid).has(m.color)) p.color = m.color | 0;
          hostRoster();
        } else if (m.t === 'pos') { m.id = pid; onPos(m); broadcast(m, pid); }
        else if (m.t === 'mood') { onMood(m); broadcast(m, pid); }
        else if (m.t === 'shot') { m.id = pid; onShot(m.o, m.v); broadcast(m, pid); }
        else if (m.t === 'hit') hostHit(pid, m.target | 0);
      };
      conn.onClose = () => {
        if (!pid) return;
        S.conns.delete(pid);
        S.roster = S.roster.filter((p) => p.id !== pid);
        hostRoster();
      };
    });
    S.role = 'host'; S.id = 0; S.phase = 'lobby';
    S.settings = { spawn: $('set-spawn').value || 'terrasse', mood: getMood() };
    S.roster = [{ id: 0, name: S.name, color: S.color, k: 0, d: 0 }];
    S.nextId = 1;
    enterLobby();
  }
  // Treffer zählt nur der Gastgeber; wer getroffen ist, ist 3 s lang raus und kann nicht noch einmal getroffen werden
  const deadUntil = new Map();
  function hostHit(by, target) {
    const now = performance.now();
    if (by === target || (deadUntil.get(target) || 0) > now) return;
    const a = S.roster.find((p) => p.id === by), b = S.roster.find((p) => p.id === target);
    if (!a || !b) return;
    deadUntil.set(target, now + 3000);
    a.k = (a.k || 0) + 1; b.d = (b.d || 0) + 1;
    const m = { t: 'killed', by, target };
    broadcast(m);
    killed(m);
    hostRoster();
  }
  function killed(m) {
    const name = (id) => S.roster.find((p) => p.id === id)?.name ?? '?';
    const f = S.figures.get(m.target);
    if (f) { f.hiddenUntil = performance.now() + 2800; f.av.root.visible = false; }
    onKilled(m.by, m.target, name(m.by), name(m.target), m.target === S.id);
    renderScores();
  }
  function renderScores() {
    const el = $('scores');
    if (!S.role || S.phase !== 'play') { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    const rows = [...S.roster].sort((a, b) => (b.k || 0) - (a.k || 0) || (a.d || 0) - (b.d || 0));
    el.innerHTML = '<div class="h">Treffer</div>' + rows.map((p) => `<div class="r${p.id === S.id ? ' me' : ''}"><span class="dot" style="background:${COLORS[p.color].hex}"></span><span class="n">${esc(p.name)}</span><b>${p.k || 0}</b><span class="d" title="selbst getroffen">✖${p.d || 0}</span></div>`).join('');
  }

  $('set-spawn').onchange = () => { if (S.role === 'host') { S.settings.spawn = $('set-spawn').value; hostRoster(); } };
  $('set-mood').onchange = () => {
    if (S.role !== 'host') return;
    S.settings.mood = +$('set-mood').value;
    setMood(S.settings.mood);
    hostRoster();
  };

  // ---------- Gast ----------
  async function join() {
    form();
    msg('start-msg', 'Verbinde …');
    const conn = await Net.join(S.room);
    const pw = await hashPw(S.room, S.pw);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Keine Antwort vom Gastgeber.')), 10000);
      conn.onData = (m) => {
        if (m.t === 'reject') { clearTimeout(timer); reject(new Error(m.reason)); }
        if (m.t === 'welcome') { clearTimeout(timer); S.id = m.id; resolve(); }
      };
      conn.onClose = () => { clearTimeout(timer); reject(new Error('Verbindung getrennt.')); };
      conn.send({ t: 'join', name: S.name, color: S.color, pw });
    }).catch((e) => { conn.close(); throw e; });
    S.role = 'guest'; S.conn = conn; S.phase = 'lobby';
    conn.onData = (m) => {
      if (m.t === 'roster') {
        const was = S.phase;
        S.roster = m.list; S.settings = m.settings; S.phase = m.phase;
        if (getMood() !== m.settings.mood && was !== 'play') setMood(m.settings.mood);
        const meP = S.roster.find((p) => p.id === S.id);
        if (meP) { S.color = meP.color; S.name = meP.name; }
        renderLobby();
        syncFigures();
      } else if (m.t === 'start') begin(m.settings);
      else if (m.t === 'pos') onPos(m);
      else if (m.t === 'mood') onMood(m);
      else if (m.t === 'shot') { if (m.id !== S.id) onShot(m.o, m.v); }
      else if (m.t === 'killed') killed(m);
    };
    conn.onClose = () => { leave(); show('pre'); msg('start-msg', 'Der Gastgeber hat den Raum geschlossen. Du kannst allein weiterlaufen.'); };
    enterLobby();
  }
  function profile(p) {
    if (p.color != null) { S.color = p.color; store.set('pinnow-farbe', COLORS[p.color].hex); }
    if (p.name) S.name = p.name;
    if (S.role === 'host') {
      const meP = S.roster.find((q) => q.id === 0);
      if (p.color != null && !taken(0).has(p.color)) meP.color = p.color;
      if (p.name) meP.name = p.name;
      hostRoster();
    } else S.conn?.send({ t: 'prof', ...p });
  }
  function enterLobby() {
    $('lobby-name').value = S.name;
    show('lobby');
    renderLobby();
  }

  // ---------- Losgehen ----------
  $('btn-go').onclick = () => {
    if (S.phase === 'play') return start(null);
    if (S.role !== 'host') return;
    S.phase = 'play';
    broadcast({ t: 'start', settings: S.settings });
    hostRoster();
    begin(S.settings);
  };
  function begin(settings) {
    S.phase = 'play';
    setMood(settings.mood);
    S.mood = settings.mood;
    const slot = Math.max(0, S.roster.findIndex((p) => p.id === S.id));
    start(settings.spawn, slot);
    renderLobby();
  }
  function leave() {
    S.host?.close(); S.conn?.close();
    S.conns.clear();
    Object.assign(S, { role: null, conn: null, host: null, roster: [], phase: 'pre' });
    syncFigures();
    renderScores();
    $('btn-together').classList.remove('on');
    $('btn-together').textContent = '👥 Zusammen';
  }
  $('btn-leave').onclick = () => { leave(); show('pre'); msg('start-msg', 'Raum verlassen.'); };
  $('btn-goto').onclick = () => {
    const other = [...S.figures.values()].find((f) => f.seen);
    if (!other) return;
    start(null);
    teleport(other.target.x + 1.2, other.target.z + 1.2, other.tyaw);
  };

  const run = (fn) => async () => {
    $('btn-host').disabled = $('btn-join').disabled = true;
    try { await fn(); } catch (e) { leave(); show('pre'); msg('start-msg', e.message); }
    $('btn-host').disabled = $('btn-join').disabled = false;
  };
  $('btn-host').onclick = run(create);
  $('btn-join').onclick = run(join);
  addEventListener('beforeunload', () => leave());

  // ---------- Figuren ----------
  function syncFigures() {
    const want = new Map(S.roster.filter((p) => p.id !== S.id).map((p) => [p.id, p]));
    for (const [id, f] of S.figures) {
      const p = want.get(id);
      if (!p || p.name !== f.name || p.color !== f.color) { scene.remove(f.av.root); S.figures.delete(id); if (p) want.set(id, { ...p, keep: f }); }
    }
    for (const [id, p] of want) {
      if (S.figures.has(id)) continue;
      const av = makeAvatar(p.name, COLORS[p.color].hex);
      const old = p.keep;
      const f = { name: p.name, color: p.color, av, pos: old?.pos ?? new THREE.Vector3(), target: old?.target ?? new THREE.Vector3(), yaw: old?.yaw ?? 0, tyaw: old?.tyaw ?? 0, speed: 0, seen: !!old?.seen, last: old?.last ?? 0, fly: false };
      av.root.visible = f.seen;
      scene.add(av.root);
      S.figures.set(id, f);
    }
  }
  function onPos(m) {
    const f = S.figures.get(m.id);
    if (!f) return;
    f.target.set(m.x, m.y, m.z);
    f.tyaw = m.yaw; f.fly = m.fly;
    if (!f.seen) { f.pos.copy(f.target); f.yaw = m.yaw; f.seen = true; f.av.root.visible = true; }
    f.last = performance.now();
  }
  function onMood(m) { if (m.mood !== getMood()) { S.mood = m.mood; setMood(m.mood); } }

  return {
    get phase() { return S.phase; },
    get active() { return !!S.role; },
    /** eigener Schuss: an alle schicken */
    shot(o, v) {
      if (!S.role || S.phase !== 'play') return;
      const m = { t: 'shot', o, v };
      if (S.role === 'host') broadcast({ ...m, id: 0 }); else S.conn.send(m);
    },
    /** eigener Ball hat Figur id getroffen */
    hit(target) {
      if (!S.role) return;
      if (S.role === 'host') hostHit(0, target); else S.conn.send({ t: 'hit', target });
    },
    targets() { return [...S.figures.entries()].filter(([, f]) => f.seen && !f.hiddenUntil).map(([id, f]) => ({ id, x: f.pos.x, y: f.pos.y, z: f.pos.z })); },
    dots() { return [...S.figures.values()].filter((f) => f.seen).map((f) => ({ x: f.pos.x, z: f.pos.z, color: COLORS[f.color].hex })); },
    /** Lobby oder Startbildschirm zeigen (👥-Knopf) */
    view() { show(S.role ? 'lobby' : 'pre'); if (S.role) renderLobby(); },
    update(dt, now) {
      if (!S.role || S.phase !== 'play') return;
      const mood = getMood();
      if (mood !== S.mood) {
        S.mood = mood;
        const m = { t: 'mood', mood };
        if (S.role === 'host') { S.settings.mood = mood; broadcast(m); } else S.conn.send(m);
      }
      S.sendT += dt;
      if (S.sendT > 1 / SEND_HZ) {
        S.sendT = 0;
        const p = me();
        const m = { t: 'pos', x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), yaw: +p.yaw.toFixed(3), fly: p.fly };
        if (S.role === 'host') broadcast({ ...m, id: 0 }); else S.conn.send(m);
      }
      for (const f of S.figures.values()) {
        if (!f.seen) continue;
        if (f.hiddenUntil) {
          if (now < f.hiddenUntil) continue;
          f.hiddenUntil = 0; f.pos.copy(f.target); f.av.root.visible = true;
        }
        const bx = f.pos.x, bz = f.pos.z;
        f.pos.lerp(f.target, 1 - Math.exp(-10 * dt));
        let dy = f.tyaw - f.yaw;
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        f.yaw += dy * (1 - Math.exp(-10 * dt));
        const sp = dt ? Math.hypot(f.pos.x - bx, f.pos.z - bz) / dt : 0;
        f.speed = THREE.MathUtils.damp(f.speed, sp, 8, dt);
        const a = f.av;
        a.root.position.copy(f.pos);
        a.root.rotation.y = f.yaw;
        const k = f.fly ? 0 : Math.min(1, f.speed / 3);
        a.phase += (f.fly ? 0 : f.speed) * dt * 2.8;
        const sw = Math.sin(a.phase) * 0.7 * k;
        a.legs[0].rotation.x = sw; a.legs[1].rotation.x = -sw;
        a.arms[0].rotation.x = -sw * 0.8; a.arms[1].rotation.x = sw * 0.8;
        a.body.position.y = Math.abs(Math.cos(a.phase)) * 0.05 * k;
        a.tag.material.opacity = now - f.last > 10000 ? 0.4 : 1;
      }
    },
  };
}
