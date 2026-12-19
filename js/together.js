// Farbball Pinnow – Lobby, Verbindung und Spielregeln. Aufgebaut wie BombRe: Startfenster (Name, Farbe, Raum, Passwort,
// Würfel) → Lobby (Mitspieler, Teams, Einladungslink mit QR-Code, Modus, Dauer, Startpunkt, Stimmung) → Runde.
// Die Browser verbinden sich direkt (WebRTC über PeerJS), kein eigener Server; der Browser des Erstellers ist Gastgeber.
// Zum Testen in zwei Tabs ohne Netz: ?local an die Adresse hängen (BroadcastChannel).
import * as THREE from 'three';

const PREFIX = 'pinnowwalk-dorf-v2-';
const LOCAL = new URLSearchParams(location.search).has('local');
const MAX = 8, SEND_HZ = 20;
export const COLORS = [
  { hex: '#ff8a2a', name: 'Orange' }, { hex: '#2f9bff', name: 'Blau' }, { hex: '#ee3f86', name: 'Pink' },
  { hex: '#4fcf5a', name: 'Grün' }, { hex: '#a46bff', name: 'Lila' }, { hex: '#ffd21f', name: 'Gelb' },
  { hex: '#18c9c0', name: 'Türkis' }, { hex: '#f4f1ea', name: 'Weiß' },
];
const NAMES = ['Kranich', 'Reiher', 'Haubentaucher', 'Fischotter', 'Kiefer', 'Seerose', 'Eisvogel', 'Dachs', 'Igel', 'Specht',
  'Moorfrosch', 'Libelle', 'Bussard', 'Rotmilan', 'Schwan', 'Hecht', 'Zander', 'Biber', 'Fuchs', 'Uhu'];
const ROOMS = ['Dorfrunde', 'Seeblick', 'Feierabend', 'Bushaltestelle', 'Gartentor', 'Kieferneck', 'Dorfstraße', 'Farbenschlacht',
  'Pinnower Runde', 'Godern', 'Sonntagsrunde', 'Nachbarn', 'Lattenzaun', 'Laternenlicht', 'Morgennebel', 'Wäscheleine'];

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

// ---------- Spiel: Lobby, Runden, Lebenspunkte, Teams ----------
export const TEAMS = [{ hex: '#e8402f', name: 'Rot' }, { hex: '#2f7de8', name: 'Blau' }];
export const HP = 3;
const REGEN_WAIT = 4000, REGEN_STEP = 1600, RESPAWN = 3200, COUNTDOWN = 3000, END_SHOW = 9000;

/**
 * Lobby und Spielrunde. Der Browser des Erstellers ist Gastgeber: er führt die Liste, zählt Lebenspunkte und Treffer
 * und reicht alles weiter. Jeder Werfer prüft seine eigenen Bälle gegen die Figuren, die er sieht (fair für den Werfer),
 * der Gastgeber prüft nur, ob der Treffer gelten darf.
 *
 * hooks: scene, me(), getMood(), setMood(i), enter(spawnKind, slot, team), makeFigure(p, hex, paintHex), view,
 *        onShot(o, v, hex, owner), onDamage(e), onKilled(e), onRespawn(), onPhase(phase), feed(text), hud()
 */
export function setupGame(H) {
  const S = {
    role: null, conn: null, host: null, conns: new Map(), id: 0, phase: 'pre', room: '', roomName: '', pw: '', pwHash: '',
    roster: [], settings: { mode: 'ffa', minutes: 5, limit: 15, spawn: 'zufall', mood: H.getMood() },
    figures: new Map(), sendT: 0, mood: -1, nextId: 1, roundEnd: 0, countEnd: 0, endAt: 0, results: null,
    name: store.get('pinnow-name') || NAMES[rndInt(NAMES.length)], color: Math.max(0, COLORS.findIndex((c) => c.hex === store.get('pinnow-farbe'))),
    pingT: 0, rtt: 0, lastHit: new Map(), lastRegen: new Map(), deadUntil: new Map(), timeT: 0,
  };
  const msg = (id, t) => { $(id).textContent = t; };
  const meP = () => S.roster.find((p) => p.id === S.id);
  const byId = (id) => S.roster.find((p) => p.id === id);
  const paintOf = (p) => (!p ? '#e8402f' : S.settings.mode === 'team' && p.team >= 0 ? TEAMS[p.team].hex : COLORS[p.color].hex);
  const shirtOf = paintOf;
  const send = (m) => { if (S.role === 'host') broadcast(m); else S.conn?.send(m); };
  const broadcast = (m, except) => { for (const [id, c] of S.conns) if (id !== except) c.send(m); };

  // ---------- Chat ----------
  // Wie bei BombRe: Nachrichten laufen über den Gastgeber, der Name und Farbe dazusetzt und an alle verteilt.
  // Gespeichert wird nichts; neue Mitspieler bekommen die letzten 20 Nachrichten.
  function hostChat(p, text) {
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!text || !p) return;
    const m = { t: 'chat', id: p.id, name: p.name, color: shirtOf(p), text, ts: Date.now() };
    broadcast(m);
    Chat.add(m);
  }
  function hostSys(text) {
    const m = { t: 'chat', id: -1, sys: true, name: '', color: 'transparent', text, ts: Date.now() };
    broadcast(m);
    Chat.add(m);
  }
  const Chat = {
    log: [], unread: 0, open: false, screen: '',
    popups: store.get('pinnow-chat-popup') !== 'aus',
    mobile: () => matchMedia('(max-width: 860px)').matches,
    visible() {
      if ($('chat').classList.contains('hidden')) return false;
      if (Chat.mobile()) return Chat.open;
      return Chat.screen === 'lobby' ? !$('start').classList.contains('hidden') : $('start').classList.contains('hidden');
    },
    line(m) {
      if (m.sys) return `<li class="sys">${esc(m.text)}</li>`;
      return `<li class="${m.id === S.id ? 'mine' : ''}"><span class="dot" style="background:${esc(m.color || '#888')}"></span><b>${esc(m.name)}</b> ${esc(m.text)}</li>`;
    },
    render() {
      const el = $('chat-log');
      el.innerHTML = Chat.log.length ? Chat.log.map(Chat.line).join('') : '<li class="muted">Noch keine Nachrichten. Sag Hallo!</li>';
      el.scrollTop = el.scrollHeight;
    },
    reset(list) { Chat.log = Array.isArray(list) ? list.slice(-50) : []; Chat.unread = 0; Chat.badge(); Chat.render(); },
    add(m) {
      if (!m || !m.text) return;
      Chat.log.push(m); if (Chat.log.length > 50) Chat.log.shift();
      Chat.render();
      if (m.id === S.id) return;
      if (!m.sys) H.chatSound?.();
      if (!Chat.visible() && !m.sys) { Chat.unread++; Chat.badge(); }
      if (Chat.popups && !m.sys && (S.phase === 'play' || !Chat.visible())) Chat.toast(m);
    },
    toast(m) {
      const box = $('chat-toasts'), t = document.createElement('div');
      t.className = 'chat-toast';
      t.innerHTML = `<span class="dot" style="background:${esc(m.color || '#888')}"></span><b>${esc(m.name)}</b> ${esc(m.text)}`;
      box.appendChild(t);
      while (box.children.length > 3) box.firstChild.remove();
      setTimeout(() => t.classList.add('out'), 4000);
      setTimeout(() => t.remove(), 4600);
    },
    badge() { const b = $('chat-badge'); b.textContent = Chat.unread > 9 ? '9+' : Chat.unread; b.classList.toggle('hidden', !Chat.unread); },
    setOpen(v) {
      Chat.open = v; document.body.classList.toggle('chat-open', v);
      if (v) { Chat.unread = 0; Chat.badge(); Chat.render(); }
    },
    place(screen) {
      const on = screen === 'lobby' || screen === 'game';
      const wasOn = Chat.screen === 'lobby' || Chat.screen === 'game';
      Chat.screen = screen;
      if (on && !wasOn && Chat.mobile() && screen === 'lobby') Chat.setOpen(true);
      $('chat').classList.toggle('hidden', !on);
      $('chat-toggle').classList.toggle('hidden', !on);
      if (!on) { Chat.setOpen(false); return; }
      $('chat-slot-' + screen).appendChild($('chat'));
      if (Chat.visible()) { Chat.unread = 0; Chat.badge(); }
      Chat.render();
    },
    send(text) {
      text = String(text || '').trim();
      if (!text) return;
      if (S.role === 'host') hostChat(byId(0), text);
      else if (S.conn) S.conn.send({ t: 'chat', text: text.slice(0, 200) });
    },
  };
  $('chat-form').addEventListener('submit', (e) => { e.preventDefault(); const i = $('chat-in'); Chat.send(i.value); i.value = ''; H.chatSent?.(); });
  $('chat-toggle').addEventListener('click', () => { Chat.setOpen(!Chat.open); if (Chat.open && !Chat.mobile()) $('chat-in').focus(); });
  $('chat-close').addEventListener('click', () => Chat.setOpen(false));
  $('chat-popup').checked = Chat.popups;
  $('chat-popup').addEventListener('change', (e) => { Chat.popups = e.target.checked; store.set('pinnow-chat-popup', Chat.popups ? 'an' : 'aus'); });
  // Handy: Chat am Griff nach unten ziehen, um ihn zu schließen
  (() => {
    const box = $('chat'); let y0 = null, dy = 0;
    const start = (e) => {
      if (!Chat.mobile() || !Chat.open || e.target.closest('input, button, label')) return;
      y0 = e.clientY; dy = 0; box.style.transition = 'none';
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* egal */ }
    };
    const move = (e) => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); box.style.transform = `translateY(${dy}px)`; };
    const end = () => {
      if (y0 === null) return;
      y0 = null; box.style.transition = 'transform .18s';
      if (dy > Math.min(90, box.offsetHeight / 3)) {
        box.style.transform = `translateY(${box.offsetHeight + 20}px)`;
        setTimeout(() => { Chat.setOpen(false); box.style.transform = ''; box.style.transition = ''; }, 180);
      } else box.style.transform = '';
    };
    for (const el of [box.querySelector('.chat-grip'), box.querySelector('.chat-head')]) {
      el.addEventListener('pointerdown', start); el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    }
  })();
  Chat.render();

  // ---------- Rangliste ----------
  // Wie bei BombRe: Jede Runde mit Sieger wird als Eintrag gespeichert (localStorage). Beim Beitreten tauschen
  // Gastgeber und Mitspieler ihre Listen aus und führen sie zusammen; so haben alle denselben Stand.
  const RANK_KEY = 'pinnow-farbball-matches';
  const Rank = {
    cache: null,
    load() {
      if (Rank.cache) return Rank.cache;
      try { const d = JSON.parse(localStorage.getItem(RANK_KEY) || '[]'); Rank.cache = Array.isArray(d) ? d.map(Rank.clean).filter(Boolean) : []; } catch { Rank.cache = []; }
      return Rank.cache;
    },
    save(all) {
      Rank.cache = all;
      let keep = all;
      for (let i = 0; i < 30 && keep.length; i++) { try { localStorage.setItem(RANK_KEY, JSON.stringify(keep)); return; } catch { keep = keep.slice(Math.ceil(keep.length * 0.1)); } }
    },
    clean(m) {
      if (!m || typeof m.id !== 'string' || !Array.isArray(m.players) || m.players.length < 2 || m.players.length > MAX) return null;
      const players = m.players.map((p) => ({ name: String(p?.name || '').slice(0, 16), score: p?.score ? 1 : 0, hits: Math.max(0, Math.min(999, p?.hits | 0)) }));
      if (players.some((p) => !p.name)) return null;
      return { id: m.id.slice(0, 40), date: +m.date || 0, mode: m.mode === 'team' ? 'team' : 'ffa', players };
    },
    packed() { return Rank.load(); },
    merge(list) {
      if (!Array.isArray(list)) return false;
      const all = Rank.load().slice(), ids = new Set(all.map((m) => m.id));
      let added = false;
      for (const raw of list) { const m = Rank.clean(raw); if (m && !ids.has(m.id)) { all.push(m); ids.add(m.id); added = true; } }
      if (added) { all.sort((a, b) => a.date - b.date); Rank.save(all); Rank.render(); }
      return added;
    },
    rows() {
      const by = new Map();
      for (const m of Rank.load()) for (const p of m.players) {
        const key = p.name.trim().toLowerCase();
        const r = by.get(key) || { name: p.name, wins: 0, hits: 0, games: 0, last: 0 };
        r.wins += p.score; r.hits += p.hits; r.games++;
        if (m.date >= r.last) { r.last = m.date; r.name = p.name; }
        by.set(key, r);
      }
      return [...by.values()].sort((a, b) => b.wins - a.wins || b.hits - a.hits || b.last - a.last);
    },
    render() {
      const rows = Rank.rows();
      const html = rows.length
        ? '<table><thead><tr><th>#</th><th>Name</th><th title="Gewonnene Runden">Siege</th><th title="Treffer insgesamt">Treffer</th><th title="Gespielte Runden">Runden</th></tr></thead><tbody>'
          + rows.slice(0, 20).map((r, i) => `<tr><td>${['🥇', '🥈', '🥉'][i] || i + 1}</td><td>${esc(r.name)}</td><td>${r.wins}</td><td>${r.hits}</td><td>${r.games}</td></tr>`).join('') + '</tbody></table>'
        : '<p class="muted">Noch keine Siege. Nach der ersten gewonnenen Runde steht hier, wer vorne liegt.</p>';
      document.querySelectorAll('.ranking').forEach((el) => { el.innerHTML = html; });
    },
  };
  Rank.render();

  // ---------- Startbildschirm ----------
  $('in-name').value = S.name;
  $('in-room').value = store.get('pinnow-raum') || ROOMS[rndInt(ROOMS.length)];
  $('in-pass').value = store.get('pinnow-pass') || randomPw();
  function swatches(el, taken, pick) {
    el.innerHTML = COLORS.map((c, i) => `<button type="button" class="sw${i === S.color ? ' on' : ''}" data-i="${i}" style="background:${c.hex}" title="${c.name}${taken.has(i) ? ' (vergeben)' : ''}" aria-label="${c.name}" ${taken.has(i) ? 'disabled' : ''}></button>`).join('');
    el.querySelectorAll('.sw').forEach((b) => { b.onclick = () => pick(+b.dataset.i); });
  }
  const preColors = () => swatches($('in-colors'), new Set(), (i) => { S.color = i; store.set('pinnow-farbe', COLORS[i].hex); preColors(); H.preview?.(COLORS[i].hex); });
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
  }
  (function readInvite() {
    const h = new URLSearchParams(location.hash.slice(1));
    const roomName = (h.get('raum') || '').trim().slice(0, 30);
    if (!slug(roomName)) return;
    const pw = hexToPw(h.get('pwx')) || '';
    $('in-room').value = roomName;
    $('in-pass').value = pw;
    history.replaceState(null, '', location.pathname + location.search);
    document.body.classList.add('invited');
    $('invite-banner').classList.remove('hidden');
    $('invite-room').textContent = roomName;
    msg('start-msg', pw ? 'Name und Farbe aussuchen, dann „Beitreten“.' : 'Name und Farbe aussuchen, Passwort vom Gastgeber eintragen, dann „Beitreten“.');
  })();

  // ---------- Lobby ----------
  const modeInputs = () => [...document.querySelectorAll('input[name=mode]')];
  const modeVal = () => modeInputs().find((i) => i.checked)?.value || 'ffa';
  const MODE_NOTE = { ffa: 'Jeder für sich: Wer am Ende die meisten Treffer hat, gewinnt die Runde.', team: 'Rot gegen Blau: Die Treffer des Teams zählen zusammen, kein Eigenbeschuss.' };
  const taken = (except) => new Set(S.roster.filter((p) => p.id !== except).map((p) => p.color));
  function renderLobby() {
    const host = S.role === 'host', team = S.settings.mode === 'team', me = meP();
    $('lobby-room').textContent = '„' + S.roomName + '“';
    const row = (p) => `<li${p.id === S.id ? ' class="me"' : ''}><span class="dot" style="background:${shirtOf(p)}"></span><span class="nm">${esc(p.name)}</span>`
      + `${p.afk ? '<span class="afk-tag">💤 AFK</span>' : ''}${p.id === 0 ? '<span class="badge">Gastgeber</span>' : ''}${p.id === S.id ? '<span class="badge you">du</span>' : ''}`
      + `${p.id !== 0 && p.ping ? `<span class="ping ${p.ping > 200 ? 'bad' : p.ping > 100 ? 'mid' : ''}">${p.ping} ms</span>` : ''}`
      + `${host && p.id !== 0 ? `<button class="kick secondary" data-id="${p.id}" title="Aus dem Raum werfen">✕</button>` : ''}</li>`;
    if (team) {
      $('lobby-players').innerHTML = TEAMS.map((t, ti) => `<li class="teamhead" style="--c:${t.hex}"><span>Team ${t.name}</span>${me && me.team !== ti && S.phase !== 'play' ? `<button class="join-team secondary" data-t="${ti}">wechseln</button>` : ''}</li>`
        + S.roster.filter((p) => p.team === ti).map(row).join('')).join('');
    } else $('lobby-players').innerHTML = S.roster.map(row).join('');
    if (S.roster.length < 2) $('lobby-players').innerHTML += '<li class="wait">Warte auf Mitspieler … Schick den Einladungslink.</li>';
    $('lobby-players').querySelectorAll('.kick').forEach((b) => { b.onclick = () => kick(+b.dataset.id); });
    $('lobby-players').querySelectorAll('.join-team').forEach((b) => { b.onclick = () => profile({ team: +b.dataset.t }); });
    if (me) swatches($('lobby-colors'), taken(S.id), (i) => profile({ color: i }));
    $('lobby-colors-wrap').classList.toggle('hidden', team);
    for (const id of ['set-time', 'set-spawn', 'set-mood']) $(id).disabled = !host || S.phase === 'play';
    modeInputs().forEach((i) => { i.checked = i.value === S.settings.mode; i.disabled = !host || S.phase === 'play'; });
    $('mode-note').textContent = MODE_NOTE[S.settings.mode];
    $('lobby-afk').classList.toggle('on', !!me?.afk);
    $('lobby-afk').setAttribute('aria-pressed', me?.afk ? 'true' : 'false');
    $('lobby-afk').textContent = me?.afk ? '💤 AFK – du setzt aus (antippen zum Mitspielen)' : '💤 AFK (aussetzen)';
    $('set-time').value = String(S.settings.minutes);
    $('set-spawn').value = S.settings.spawn;
    $('set-mood').value = S.settings.mood;
    const playing = S.phase === 'play' || S.phase === 'end';
    $('btn-go').textContent = playing ? 'Zurück ins Spiel' : host ? 'Spiel starten' : 'Warte auf den Gastgeber …';
    $('btn-go').disabled = !playing && !host;
    $('btn-go').className = host || playing ? '' : 'secondary';
    const active = S.roster.filter((p) => !p.afk).length;
    $('lobby-note').textContent = playing ? 'Die Runde läuft – du kannst jederzeit wieder rein.' : host ? (active < 2 ? 'Du kannst schon starten und üben, oder auf Mitspieler warten.' : `${active} Spieler bereit. Du bist Gastgeber: Lass diesen Tab offen.`) : 'Der Gastgeber startet das Spiel.';
    $('btn-together').classList.add('on');
    $('btn-together').textContent = `👥 ${S.roster.length}`;
    updateInvite();
    H.hud();
  }
  function inviteLink() {
    const p = new URLSearchParams({ raum: S.roomName });
    if ($('inv-pw').checked && S.pw) p.set('pwx', pwToHex(S.pw));
    return location.origin + location.pathname + (LOCAL ? '?local' : '') + '#' + p.toString();
  }
  let qrFor = '';
  function updateInvite() {
    const link = inviteLink();
    $('inv-link').value = link;
    msg('inv-msg', $('inv-pw').checked ? 'Der Link enthält das Passwort: öffnen, Farbe wählen, beitreten.' : 'Ohne Passwort im Link: Sag das Passwort separat.');
    if (qrFor !== link) { qrFor = link; drawQr(link); }
  }
  async function drawQr(link) {
    try {
      if (!window.qrcode) await new Promise((ok, bad) => { const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js'; s.onload = ok; s.onerror = bad; document.head.append(s); });
      const q = window.qrcode(0, 'M'); q.addData(link); q.make();
      $('inv-qr').innerHTML = q.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
    } catch { $('inv-qr').innerHTML = ''; }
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
    $('btn-share').onclick = () => navigator.share({ title: 'Farbball Pinnow', text: `Farbball in Pinnow, Raum „${S.roomName}“ – komm rein:`, url: inviteLink() }).catch(() => {});
  }
  $('lobby-name-form').onsubmit = (e) => { e.preventDefault(); const n = $('lobby-name').value.trim().slice(0, 16); if (n) { store.set('pinnow-name', n); profile({ name: n }); } };
  const show = (view) => {
    $('view-pre').classList.toggle('hidden', view !== 'pre');
    $('view-lobby').classList.toggle('hidden', view !== 'lobby');
  };

  // ---------- Gastgeber ----------
  function hostRoster() {
    broadcast({ t: 'roster', list: S.roster, phase: S.phase, settings: S.settings });
    renderLobby();
    syncFigures();
  }
  function freeColor(want, except) {
    const t = taken(except);
    if (!t.has(want)) return want;
    for (let i = 0; i < COLORS.length; i++) if (!t.has(i)) return i;
    return want;
  }
  const smallerTeam = () => (S.roster.filter((p) => p.team === 0).length <= S.roster.filter((p) => p.team === 1).length ? 0 : 1);
  function balanceTeams() {
    // nach Moduswechsel: abwechselnd verteilen
    S.roster.forEach((p, i) => { p.team = S.settings.mode === 'team' ? i % 2 : -1; });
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
          const p = { id: pid, name: String(m.name).slice(0, 16) || 'Gast', color: freeColor(m.color | 0, pid), team: S.settings.mode === 'team' ? smallerTeam() : -1, k: 0, d: 0, hp: HP, ping: 0 };
          S.roster.push(p);
          conn.send({ t: 'welcome', id: pid, left: S.phase === 'play' ? S.roundEnd - performance.now() : 0, chat: Chat.log.slice(-20), rank: Rank.packed() });
          hostRoster();
          hostSys(`${p.name} ist dazugekommen`);
          return;
        }
        if (!pid) return;
        const p = byId(pid);
        if (!p) return;
        if (m.t === 'prof') {
          if (m.name && m.name !== p.name) { hostSys(`${p.name} heißt jetzt ${String(m.name).slice(0, 16)}`); p.name = String(m.name).slice(0, 16); }
          if (m.afk != null) { p.afk = !!m.afk; if (p.afk && S.phase === 'play') { p.hp = 0; } hostSys(`${p.name} ${p.afk ? 'setzt aus' : 'spielt wieder mit'}`); }
          if (m.color != null && !taken(pid).has(m.color)) p.color = m.color | 0;
          if (m.team === 0 || m.team === 1) if (S.settings.mode === 'team' && S.phase !== 'play') p.team = m.team;
          if (m.ping != null) { p.ping = Math.round(m.ping); if (!m.name && m.color == null && m.team == null) { pingDirty = true; return; } }
          hostRoster();
        } else if (m.t === 'pos') { m.id = pid; onPos(m); broadcast(m, pid); }
        else if (m.t === 'mood') { onMood(m); broadcast(m, pid); }
        else if (m.t === 'shot') { m.id = pid; onShot(m); broadcast(m, pid); }
        else if (m.t === 'hit') hostHit(pid, m.target | 0, m.zone, m.at);
        else if (m.t === 'ping') conn.send({ t: 'pong', c: m.c });
        else if (m.t === 'chat') hostChat(p, m.text);
        else if (m.t === 'rank') { if (Rank.merge(m.list)) broadcast({ t: 'rank', list: Rank.packed() }); }
      };
      conn.onClose = () => {
        if (!pid) return;
        const p = byId(pid);
        S.conns.delete(pid);
        S.roster = S.roster.filter((q) => q.id !== pid);
        hostRoster();
        if (p) hostSys(`${p.name} ist gegangen`);
      };
    });
    S.role = 'host'; S.id = 0; S.phase = 'lobby';
    Chat.reset([]);
    S.settings = { mode: modeVal(), minutes: +$('set-time').value || 5, limit: 15, spawn: $('set-spawn').value || 'zufall', mood: H.getMood() };
    S.roster = [{ id: 0, name: S.name, color: S.color, team: S.settings.mode === 'team' ? 0 : -1, k: 0, d: 0, hp: HP, ping: 0 }];
    S.nextId = 1;
    enterLobby();
  }
  let pingDirty = false;
  function kick(id) {
    const c = S.conns.get(id);
    if (!c) return;
    c.send({ t: 'kicked' });
    setTimeout(() => c.close(), 200);
  }
  modeInputs().forEach((i) => { i.onchange = () => { if (S.role !== 'host') return; S.settings.mode = modeVal(); balanceTeams(); hostRoster(); }; });
  $('mode-note').textContent = MODE_NOTE.ffa;
  $('lobby-afk').onclick = () => { const me = meP(); if (me) profile({ afk: !me.afk }); };
  $('set-time').onchange = () => { if (S.role === 'host') { S.settings.minutes = +$('set-time').value; hostRoster(); } };
  $('set-spawn').onchange = () => { if (S.role === 'host') { S.settings.spawn = $('set-spawn').value; hostRoster(); } };
  $('set-mood').onchange = () => { if (S.role !== 'host') return; S.settings.mood = +$('set-mood').value; H.setMood(S.settings.mood); hostRoster(); };

  // Treffer: nur der Gastgeber entscheidet. Kopf = 2, Körper = 1. Kein Eigenbeschuss im Team.
  function hostHit(by, target, zone, at) {
    const now = performance.now();
    if (S.phase !== 'play' || now < S.countEnd || by === target) return;
    const a = byId(by), b = byId(target);
    if (!a || !b || a.hp <= 0 || b.hp <= 0 || a.afk || b.afk) return;
    if (S.settings.mode === 'team' && a.team === b.team) return;
    const dmg = zone === 'head' ? 2 : 1;
    b.hp = Math.max(0, b.hp - dmg);
    S.lastHit.set(target, now);
    const e = { t: 'dmg', by, target, hp: b.hp, zone, at };
    broadcast(e); onDamage(e);
    if (b.hp <= 0) {
      a.k++; b.d++;
      S.deadUntil.set(target, now + RESPAWN);
      const k = { t: 'killed', by, target, zone };
      broadcast(k); onKilled(k);
      hostRoster();
      const lead = S.settings.mode === 'team' ? Math.max(...[0, 1].map((t) => teamScore(t))) : Math.max(...S.roster.map((p) => p.k));
      if (S.settings.limit && lead >= S.settings.limit) endRound();
    }
  }
  const teamScore = (t) => S.roster.filter((p) => p.team === t).reduce((s, p) => s + p.k, 0);
  function hostTick(now) {
    if (S.phase === 'play') {
      if (now >= S.roundEnd) return endRound();
      for (const p of S.roster) {
        const du = S.deadUntil.get(p.id);
        if (p.hp <= 0 && du && now >= du) { p.hp = HP; S.deadUntil.delete(p.id); const m = { t: 'hp', id: p.id, hp: HP, respawn: 1 }; broadcast(m); onHp(m); continue; }
        if (p.hp > 0 && p.hp < HP && now - (S.lastHit.get(p.id) || 0) > REGEN_WAIT && now - (S.lastRegen.get(p.id) || 0) > REGEN_STEP) {
          p.hp++; S.lastRegen.set(p.id, now);
          const m = { t: 'hp', id: p.id, hp: p.hp }; broadcast(m); onHp(m);
        }
      }
      if (now - S.timeT > 5000) { S.timeT = now; broadcast({ t: 'time', left: S.roundEnd - now }); }
    } else if (S.phase === 'end' && now >= S.endAt) {
      S.phase = 'lobby';
      hostRoster();
      H.onPhase('lobby');
    }
    if (pingDirty && now - S.timeT > 1000) { pingDirty = false; hostRoster(); }
  }
  function startRound() {
    const now = performance.now();
    for (const p of S.roster) { p.k = 0; p.d = 0; p.hp = HP; }
    S.deadUntil.clear(); S.lastHit.clear();
    S.phase = 'play';
    S.countEnd = now + COUNTDOWN;
    S.roundEnd = S.countEnd + S.settings.minutes * 60000;
    const m = { t: 'start', settings: S.settings, left: S.roundEnd - now, count: COUNTDOWN, list: S.roster };
    broadcast(m);
    hostRoster();
    begin(m);
  }
  function endRound() {
    S.phase = 'end';
    S.endAt = performance.now() + END_SHOW;
    const r = results();
    const players = S.roster.filter((p) => !p.afk);
    let match = null;
    if (players.length >= 2 && players.some((p) => p.k > 0)) {
      const winners = r.team ? (r.scores[0] === r.scores[1] ? [] : players.filter((p) => p.team === (r.scores[0] > r.scores[1] ? 0 : 1)))
        : (r.rows.length > 1 && r.rows[1].k === r.rows[0].k ? [] : [r.rows[0]]);
      match = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), date: Date.now(), mode: S.settings.mode,
        players: players.map((p) => ({ name: p.name, score: winners.some((w) => w.id === p.id) ? 1 : 0, hits: p.k })) };
      Rank.merge([match]);
    }
    const m = { t: 'end', list: S.roster, settings: S.settings, match };
    broadcast(m);
    showEnd(m);
    hostRoster();
  }

  // ---------- Gast ----------
  async function join() {
    form();
    msg('start-msg', 'Verbinde …');
    const conn = await Net.join(S.room);
    const pw = await hashPw(S.room, S.pw);
    let left = 0;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Keine Antwort vom Gastgeber.')), 10000);
      conn.onData = (m) => {
        if (m.t === 'reject') { clearTimeout(timer); reject(new Error(m.reason)); }
        if (m.t === 'welcome') { clearTimeout(timer); S.id = m.id; left = m.left; Chat.reset(m.chat); Rank.merge(m.rank); resolve(); }
      };
      conn.onClose = () => { clearTimeout(timer); reject(new Error('Verbindung getrennt.')); };
      conn.send({ t: 'join', name: S.name, color: S.color, pw });
    }).catch((e) => { conn.close(); throw e; });
    S.role = 'guest'; S.conn = conn; S.phase = 'lobby';
    conn.send({ t: 'rank', list: Rank.packed() });
    let first = true;
    conn.onData = (m) => {
      if (m.t === 'roster') {
        const was = S.phase;
        S.roster = m.list; S.settings = m.settings;
        if (m.phase !== 'play' && m.phase !== 'end') S.phase = m.phase;
        if (H.getMood() !== m.settings.mood && was !== 'play') H.setMood(m.settings.mood);
        const me = meP();
        if (me) { S.color = me.color; S.name = me.name; }
        if (first && m.phase === 'play' && left > 0) {
          // mitten in eine laufende Runde: direkt rein
          first = false;
          begin({ settings: m.settings, left, count: 0, list: m.list });
        }
        first = false;
        if (was === 'end' && m.phase === 'lobby') H.onPhase('lobby');
        renderLobby();
        syncFigures();
      } else if (m.t === 'start') begin(m);
      else if (m.t === 'pos') onPos(m);
      else if (m.t === 'mood') onMood(m);
      else if (m.t === 'shot') { if (m.id !== S.id) onShot(m); }
      else if (m.t === 'dmg') onDamage(m);
      else if (m.t === 'killed') onKilled(m);
      else if (m.t === 'hp') onHp(m);
      else if (m.t === 'time') S.roundEnd = performance.now() + m.left - S.rtt / 2;
      else if (m.t === 'end') { if (m.match) Rank.merge([m.match]); showEnd(m); }
      else if (m.t === 'chat') Chat.add(m);
      else if (m.t === 'rank') Rank.merge(m.list);
      else if (m.t === 'pong') { S.rtt = performance.now() - m.c; conn.send({ t: 'prof', ping: S.rtt }); }
      else if (m.t === 'kicked') { leave(); show('pre'); msg('start-msg', 'Der Gastgeber hat dich aus dem Raum genommen.'); $('start').classList.remove('hidden'); }
    };
    conn.onClose = () => {
      if (!S.role) return;
      leave(); show('pre');
      msg('start-msg', 'Der Gastgeber hat den Raum geschlossen. Du kannst allein weiterlaufen.');
      H.feed('Verbindung zum Gastgeber getrennt');
    };
    enterLobby();
  }
  function profile(p) {
    if (p.color != null) { S.color = p.color; store.set('pinnow-farbe', COLORS[p.color].hex); }
    if (p.name) S.name = p.name;
    if (p.afk === false && S.phase === 'play') setTimeout(() => { const me = meP(); if (me && !me.afk) H.enter(S.settings.spawn === 'zufall' ? 'zufall' : 'zufall', 0, S.settings.mode === 'team' ? me.team : -1); }, 300);
    if (p.afk === true) H.spectate?.();
    if (S.role === 'host') {
      const me = byId(0);
      if (p.color != null && !taken(0).has(p.color)) me.color = p.color;
      if (p.name) me.name = p.name;
      if (p.team != null && S.settings.mode === 'team') me.team = p.team;
      if (p.afk != null) { me.afk = !!p.afk; if (me.afk && S.phase === 'play') me.hp = 0; hostSys(`${me.name} ${me.afk ? 'setzt aus' : 'spielt wieder mit'}`); }
      hostRoster();
    } else S.conn?.send({ t: 'prof', ...p });
  }
  function enterLobby() {
    $('lobby-name').value = S.name;
    show('lobby');
    document.body.classList.add('in-room');
    Chat.place('lobby');
    renderLobby();
  }

  // ---------- Runde ----------
  $('btn-go').onclick = () => {
    if (S.phase === 'play' || S.phase === 'end') return H.enter(null);
    if (S.role !== 'host') return;
    startRound();
  };
  function begin(m) {
    S.settings = m.settings;
    if (m.list) S.roster = m.list;
    S.phase = 'play';
    const now = performance.now();
    S.countEnd = now + (m.count || 0);
    S.roundEnd = now + m.left - (S.role === 'guest' ? S.rtt / 2 : 0);
    H.setMood(m.settings.mood);
    S.mood = m.settings.mood;
    for (const f of S.figures.values()) f.av.clearPaint();
    syncFigures();
    const me = meP();
    const slot = Math.max(0, S.roster.filter((p) => S.settings.mode !== 'team' || p.team === me?.team).findIndex((p) => p.id === S.id));
    if (me?.afk) H.spectate?.();
    else H.enter(S.settings.spawn, slot, S.settings.mode === 'team' ? me?.team ?? -1 : -1);
    Chat.place('game');
    H.onPhase('play', { count: m.count || 0 });
    renderLobby();
  }
  function showEnd(m) {
    S.phase = 'end';
    S.roster = m.list;
    H.onPhase('end', { results: results(), me: S.id });
    renderLobby();
  }
  function results() {
    const team = S.settings.mode === 'team';
    const rows = [...S.roster].sort((a, b) => b.k - a.k || a.d - b.d);
    let winner = '';
    if (team) {
      const a = teamScore(0), b = teamScore(1);
      winner = a === b ? 'Unentschieden' : `Team ${TEAMS[a > b ? 0 : 1].name} gewinnt`;
      return { team, rows, winner, scores: [a, b], won: a !== b && meP()?.team === (a > b ? 0 : 1) };
    }
    const top = rows[0];
    winner = rows.length > 1 && rows[1].k === top.k ? 'Unentschieden' : `${top.name} gewinnt`;
    return { team, rows, winner, won: top.id === S.id && !(rows.length > 1 && rows[1].k === top.k) };
  }
  function leave() {
    S.host?.close(); S.conn?.close();
    S.conns.clear();
    Object.assign(S, { role: null, conn: null, host: null, roster: [], phase: 'pre' });
    document.body.classList.remove('in-room');
    Chat.place('');
    syncFigures();
    $('btn-together').classList.remove('on');
    $('btn-together').textContent = '👥 Zusammen';
    H.onPhase('pre');
    H.hud();
  }
  $('btn-leave').onclick = () => { leave(); show('pre'); msg('start-msg', 'Raum verlassen.'); };
  const run = (fn) => async () => {
    $('btn-host').disabled = $('btn-join').disabled = true;
    try { await fn(); } catch (e) { leave(); show('pre'); msg('start-msg', e.message); }
    $('btn-host').disabled = $('btn-join').disabled = false;
  };
  $('btn-host').onclick = run(create);
  $('btn-join').onclick = run(join);
  addEventListener('beforeunload', () => leave());

  // ---------- Figuren der anderen ----------
  // Jede Figur zeigt den Zustand von vor 100 ms und blendet zwischen den empfangenen Lagen über: ruckelfrei trotz 15 Nachrichten/s.
  const DELAY = 110;
  function syncFigures() {
    const want = new Map(S.roster.filter((p) => p.id !== S.id).map((p) => [p.id, p]));
    for (const [id, f] of S.figures) {
      const p = want.get(id);
      if (!p || p.name !== f.name || shirtOf(p) !== f.shirt) { H.scene.remove(f.av.root); f.av.dispose(); S.figures.delete(id); if (p) want.set(id, { ...p, keep: f }); }
    }
    for (const [id, p] of want) {
      if (S.figures.has(id)) { S.figures.get(id).hp = p.hp; continue; }
      const shirt = shirtOf(p);
      const av = H.makeFigure(p.name, shirt, paintOf(p));
      const old = p.keep;
      const f = { id, name: p.name, shirt, av, snaps: old?.snaps ?? [], seen: !!old?.seen, hp: p.hp, last: 0, state: old?.state ?? null };
      av.root.visible = f.seen && p.hp > 0;
      H.scene.add(av.root);
      S.figures.set(id, f);
    }
  }
  function onPos(m) {
    const f = S.figures.get(m.id);
    if (!f) return;
    f.snaps.push({ t: performance.now(), x: m.x, y: m.y, z: m.z, yaw: m.yaw, c: m.c || 0, cl: m.cl || 0, fly: !!m.fly });
    if (f.snaps.length > 30) f.snaps.shift();
    if (!f.seen) { f.seen = true; f.av.root.visible = f.hp > 0; }
    f.last = performance.now();
  }
  function sample(f, t) {
    const s = f.snaps;
    if (!s.length) return null;
    if (t <= s[0].t) return s[0];
    for (let i = s.length - 1; i > 0; i--) {
      if (s[i - 1].t <= t) {
        const a = s[i - 1], b = s[i];
        if (t >= b.t) return b;            // neuester Stand (kurz extrapolieren lohnt nicht)
        const k = (t - a.t) / Math.max(1, b.t - a.t);
        let dy = b.yaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k, yaw: a.yaw + dy * k, c: a.c + (b.c - a.c) * k, cl: b.cl, fly: b.fly };
      }
    }
    return s[s.length - 1];
  }
  function onShot(m) {
    const p = byId(m.id);
    H.onShot(m.o, m.v, paintOf(p), m.id);
    S.figures.get(m.id)?.av.throw();
  }
  function onDamage(e) {
    const p = byId(e.target);
    if (p) p.hp = e.hp;
    const f = S.figures.get(e.target);
    if (f) f.hp = e.hp;
    const shooter = byId(e.by);
    H.onDamage({ ...e, hex: paintOf(shooter), fig: f, meTarget: e.target === S.id, meShooter: e.by === S.id, shooterPos: S.figures.get(e.by)?.state });
  }
  function onKilled(e) {
    const a = byId(e.by), b = byId(e.target);
    const f = S.figures.get(e.target);
    if (f) { f.av.st.dead = 1; f.hp = 0; }
    H.onKilled({ ...e, byName: a?.name ?? '?', targetName: b?.name ?? '?', byHex: paintOf(a), targetHex: paintOf(b), meTarget: e.target === S.id, meShooter: e.by === S.id, head: e.zone === 'head' });
    H.hud();
  }
  function onHp(m) {
    const p = byId(m.id);
    if (p) p.hp = m.hp;
    const f = S.figures.get(m.id);
    if (f) {
      f.hp = m.hp;
      if (m.respawn) { f.av.st.dead = 0; f.av.clearPaint(); f.snaps.length = 0; f.av.root.visible = false; f.seen = false; }
    }
    if (m.id === S.id) H.onHp(m);
  }
  function onMood(m) { if (m.mood !== H.getMood()) { S.mood = m.mood; H.setMood(m.mood); } }

  // ---------- nach außen ----------
  return {
    get phase() { return S.phase; },
    get active() { return !!S.role; },
    get id() { return S.id; },
    get mode() { return S.settings.mode; },
    get myHex() { return meP() ? paintOf(meP()) : COLORS[S.color].hex; },
    get myTeam() { return meP()?.team ?? -1; },
    get hp() { return S.role ? meP()?.hp ?? HP : HP; },
    get counting() { return S.phase === 'play' && performance.now() < S.countEnd; },
    get countLeft() { return Math.max(0, S.countEnd - performance.now()); },
    get timeLeft() { return Math.max(0, S.roundEnd - performance.now()); },
    get playing() { return S.phase === 'play'; },
    roster: () => S.roster,
    teamScore,
    paintOf, byId,
    view() { show(S.role ? 'lobby' : 'pre'); if (S.role) { Chat.place('lobby'); renderLobby(); } },
    /** Menü zu: Chat wandert ins Spiel */
    closed() { if (S.role) Chat.place('game'); },
    chat: () => Chat,
    get afk() { return !!meP()?.afk; },
    shot(o, v) { if (S.role && S.phase === 'play') send({ t: 'shot', o, v }); },
    /** eigener Ball traf Figur target */
    hit(target, zone, at) {
      if (!S.role || S.phase !== 'play') return;
      if (S.role === 'host') hostHit(0, target, zone, at); else S.conn.send({ t: 'hit', target, zone, at });
    },
    /** Trefferziele: Figuren, die gerade stehen (Kopf oben, beim Ducken kleiner) */
    targets() {
      const list = [];
      for (const [id, f] of S.figures) {
        const st = f.state;
        if (!st || !f.av.root.visible || f.hp <= 0 || byId(id)?.afk) continue;
        if (S.settings.mode === 'team' && byId(id)?.team === meP()?.team && S.role) {
          list.push({ id, friend: true, hit: (p) => zoneAt(st, p) });
          continue;
        }
        list.push({ id, hit: (p) => zoneAt(st, p) });
      }
      return list;
    },
    dots() { return [...S.figures.values()].filter((f) => f.state && f.av.root.visible).map((f) => ({ x: f.state.x, z: f.state.z, color: f.shirt })); },
    update(dt, now) {
      if (!S.role) return;
      if (S.role === 'host') hostTick(now);
      else if (now - S.pingT > 2000) { S.pingT = now; S.conn.send({ t: 'ping', c: now }); }
      if (S.phase === 'play') {
        const mood = H.getMood();
        if (mood !== S.mood) { S.mood = mood; send({ t: 'mood', mood }); if (S.role === 'host') S.settings.mood = mood; }
        S.sendT += dt;
        if (S.sendT > 1 / SEND_HZ && !meP()?.afk) {
          S.sendT = 0;
          const p = H.me();
          const m = { t: 'pos', x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), yaw: +p.yaw.toFixed(3), c: +p.c.toFixed(2), cl: p.cl ? 1 : 0, fly: p.fly };
          if (S.role === 'host') broadcast({ ...m, id: 0 }); else S.conn.send(m);
        }
      }
      const t = now - DELAY;
      for (const f of S.figures.values()) {
        const s = sample(f, t);
        if (!s) continue;
        const prev = f.state;
        f.state = s;
        const a = f.av;
        a.root.position.set(s.x, s.y, s.z);
        a.root.rotation.y = s.yaw;
        const sp = prev && dt ? Math.hypot(s.x - prev.x, s.z - prev.z) / dt : 0;
        a.st.speed = THREE.MathUtils.damp(a.st.speed, s.fly ? 0 : Math.min(8, sp), 10, dt);
        a.st.crouch = s.c;
        a.st.climb = THREE.MathUtils.damp(a.st.climb, s.cl, 8, dt);
        a.update(dt);
        if (a.tag) a.tag.position.y = 2.15 - s.c * 0.45;
      }
    },
  };
}

/** Trefferzone an einer Figur: Kopf (oben 28 cm) oder Körper; beim Ducken ist die Figur 1,25 m hoch */
function zoneAt(st, p) {
  const dy = p.y - st.y, h = 1.82 - st.c * 0.57;
  if (dy < 0 || dy > h + 0.05) return null;
  const d = Math.hypot(p.x - st.x, p.z - st.z);
  if (dy > h - 0.28) return d < 0.17 ? 'head' : null;
  return d < (dy < 0.95 - st.c * 0.4 ? 0.22 : 0.3) ? 'body' : null;
}
