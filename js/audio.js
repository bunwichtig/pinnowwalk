// Geräusche, live im Browser erzeugt (keine Sounddateien): Wurf, Platschen, Treffer, Kopftreffer, getroffen,
// raus, Schritte, Countdown, Rundenende. Räumlich: Lautstärke und Stereo nach Abstand und Richtung.
let ctx = null, master = null, noiseBuf = null, muted = false;
try { muted = localStorage.getItem('pinnow-ton') === 'aus'; } catch { /* egal */ }

function ensure() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  master = ctx.createGain();
  master.gain.value = muted ? 0 : 0.7;
  master.connect(ctx.destination);
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 1.2, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return ctx;
}
addEventListener('pointerdown', () => { ensure(); ctx?.state === 'suspended' && ctx.resume(); }, { once: false });
addEventListener('keydown', () => { ensure(); ctx?.state === 'suspended' && ctx.resume(); });

function out(pan = 0, gain = 1) {
  const g = ctx.createGain();
  g.gain.value = gain;
  if (ctx.createStereoPanner) {
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    g.connect(p); p.connect(master);
  } else g.connect(master);
  return g;
}
function noise(dest, t, dur, f0, f1, q = 1, type = 'bandpass', vol = 1) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(f0, t);
  f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f); f.connect(g); g.connect(dest);
  src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.05);
}
function tone(dest, t, dur, f0, f1, type = 'sine', vol = 0.5) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(dest);
  o.start(t); o.stop(t + dur + 0.05);
}

/** Lage relativ zum Hörer: { dist, pan } → Lautstärke */
const fall = (dist) => 1 / (1 + (dist || 0) * 0.12);

export const sfx = {
  get muted() { return muted; },
  set muted(m) { muted = m; try { localStorage.setItem('pinnow-ton', m ? 'aus' : 'an'); } catch { /* egal */ } if (master) master.gain.value = m ? 0 : 0.7; },
  throw(dist = 0, pan = 0) {
    if (!ensure()) return; const t = ctx.currentTime, o = out(pan, fall(dist));
    noise(o, t, 0.22, 600, 2400, 0.8, 'bandpass', 0.5);
    tone(o, t, 0.08, 240, 120, 'triangle', 0.12);
  },
  splat(dist = 0, pan = 0) {
    if (!ensure()) return; const t = ctx.currentTime, o = out(pan, fall(dist) * 0.9);
    noise(o, t, 0.18, 1800, 300, 1.2, 'lowpass', 0.9);
    noise(o, t + 0.01, 0.12, 3500, 900, 2, 'bandpass', 0.3);
    tone(o, t, 0.09, 180, 60, 'sine', 0.35);
  },
  hitMarker(head) {
    if (!ensure()) return; const t = ctx.currentTime, o = out(0, 0.6);
    tone(o, t, 0.07, head ? 1800 : 1200, head ? 2400 : 1100, 'square', 0.12);
    if (head) tone(o, t + 0.06, 0.08, 2600, 2600, 'square', 0.08);
  },
  hurt() {
    if (!ensure()) return; const t = ctx.currentTime, o = out(0, 1);
    noise(o, t, 0.25, 900, 200, 1, 'lowpass', 1);
    tone(o, t, 0.25, 140, 70, 'sawtooth', 0.15);
  },
  out() {
    if (!ensure()) return; const t = ctx.currentTime, o = out(0, 1);
    [440, 330, 220].forEach((f, i) => tone(o, t + i * 0.12, 0.22, f, f * 0.94, 'triangle', 0.2));
    noise(o, t, 0.5, 600, 100, 0.7, 'lowpass', 0.6);
  },
  kill() {
    if (!ensure()) return; const t = ctx.currentTime, o = out(0, 0.8);
    [660, 880, 1320].forEach((f, i) => tone(o, t + i * 0.07, 0.16, f, f, 'triangle', 0.16));
  },
  step(dist = 0, pan = 0, soft = false) {
    if (!ensure()) return; const t = ctx.currentTime, o = out(pan, fall(dist) * (soft ? 0.15 : 0.25));
    noise(o, t, 0.07, soft ? 500 : 900, 200, 1, 'lowpass', 0.5);
  },
  beep(high) {
    if (!ensure()) return; const t = ctx.currentTime, o = out(0, 0.7);
    tone(o, t, high ? 0.35 : 0.16, high ? 880 : 520, high ? 880 : 520, 'sine', 0.3);
  },
  fanfare(win) {
    if (!ensure()) return; const t = ctx.currentTime, o = out(0, 0.8);
    const notes = win ? [523, 659, 784, 1047] : [392, 349, 311, 262];
    notes.forEach((f, i) => tone(o, t + i * 0.15, 0.3, f, f, 'triangle', 0.22));
  },
  regen() {
    if (!ensure()) return; const t = ctx.currentTime, o = out(0, 0.4);
    tone(o, t, 0.15, 500, 900, 'sine', 0.15);
  },
  chat() {
    if (!ensure()) return; const t = ctx.currentTime, o = out(0, 0.5);
    tone(o, t, 0.09, 880, 880, 'sine', 0.12); tone(o, t + 0.09, 0.12, 1320, 1320, 'sine', 0.1);
  },
  empty() {
    if (!ensure()) return; const t = ctx.currentTime, o = out(0, 0.5);
    tone(o, t, 0.05, 300, 250, 'square', 0.06);
  },
};
