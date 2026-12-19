// Darstellung im Stil von Post-Aipocalypse, für die Dioramen abgespeckt:
// Nebel in Schwaden, Himmel mit Sonne, HDR-Bild mit Glühen, Filmkurve, Farbstimmung, Vignette und Korn,
// Blätter aus einer auf Canvas gemalten Textur und Gras, das sich im Wind wiegt und beim Gehen ausweicht.
import * as THREE from 'three';

export const U = {
  time: { value: 0 },
  player: { value: new THREE.Vector3() },
  sun: { value: new THREE.Vector3(0.3, 0.6, 0.5).normalize() },
};

export const NOISE_GLSL = `
float hash12(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1,0)), f.x), mix(hash12(i + vec2(0,1)), hash12(i + vec2(1,1)), f.x), f.y); }`;

// ---------- Stimmungen ----------
const C = (r, g, b) => new THREE.Color(r, g, b);
export const MOODS = [
  { name: 'Sommertag', sun: [0.45, 0.62, 0.55], sunColor: C(1.0, 0.93, 0.8), sunI: 3.2, hemiSky: C(0.72, 0.82, 1.0), hemiGround: C(0.36, 0.38, 0.24), hemi: 1.25,
    zenith: C(0.22, 0.45, 0.82), horizon: C(0.74, 0.83, 0.9), see: 420, banks: 0.35, mist: 0.0, exposure: 1.0, bloom: 0.35, cut: 1.6, lift: [0.0, 0.004, 0.012], warm: 0.0, lamps: 0 },
  { name: 'Goldener Abend', sun: [-0.75, 0.16, 0.35], sunColor: C(1.0, 0.62, 0.32), sunI: 3.0, hemiSky: C(0.55, 0.55, 0.75), hemiGround: C(0.3, 0.22, 0.14), hemi: 0.95,
    zenith: C(0.16, 0.22, 0.45), horizon: C(0.98, 0.66, 0.42), see: 300, banks: 0.6, mist: 0.15, exposure: 1.1, bloom: 0.7, cut: 1.1, lift: [0.012, 0.004, 0.0], warm: 0.08, lamps: 1 },
  { name: 'Morgennebel', sun: [0.55, 0.2, -0.6], sunColor: C(1.0, 0.86, 0.66), sunI: 1.6, hemiSky: C(0.75, 0.8, 0.82), hemiGround: C(0.36, 0.38, 0.3), hemi: 1.5,
    zenith: C(0.55, 0.62, 0.66), horizon: C(0.78, 0.8, 0.78), see: 75, banks: 1.0, mist: 0.75, exposure: 1.05, bloom: 0.5, cut: 1.2, lift: [0.006, 0.008, 0.008], warm: 0.0, lamps: 0.4 },
];

// ---------- Nebel: Schwaden aus Rauschen, zur Sonne hin wärmer, Bodennebel am Morgen ----------
// fogNear dient als Uhr für den Wind, fogFar als Sichtweite; Schwaden und Bodennebel stecken als Zahlen im Shader
// (bei einem Stimmungswechsel wird neu übersetzt).
export function installFog(mood, groundY = 0) {
  const s = new THREE.Vector3(...mood.sun).normalize();
  const f = (v) => v.toFixed(4);
  THREE.ShaderChunk.fog_pars_vertex = `
#ifdef USE_FOG
  varying vec3 vFogRay;
#endif`;
  THREE.ShaderChunk.fog_vertex = `
#ifdef USE_FOG
  vFogRay = mvPosition.xyz * mat3(viewMatrix);
#endif`;
  THREE.ShaderChunk.fog_pars_fragment = `
#ifdef USE_FOG
  uniform vec3 fogColor; uniform float fogNear, fogFar; varying vec3 vFogRay;
  float fogHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float fogNoise(vec3 x) {
    vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(fogHash(i), fogHash(i + vec3(1,0,0)), f.x), mix(fogHash(i + vec3(0,1,0)), fogHash(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(fogHash(i + vec3(0,0,1)), fogHash(i + vec3(1,0,1)), f.x), mix(fogHash(i + vec3(0,1,1)), fogHash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  vec3 fogTint(vec3 dir) {
    float s = max(dot(dir, vec3(${f(s.x)}, ${f(s.y)}, ${f(s.z)})), 0.0);
    return fogColor * (0.9 + 0.14 * smoothstep(-0.05, 0.5, dir.y)) + fogColor * vec3(1.2, 0.95, 0.6) * pow(s, 6.0) * 0.7;
  }
  float fogAmount(vec3 ray) {
    float dist = length(ray);
    vec3 wind = vec3(fogNear, 0.0, fogNear * 0.4);
    vec3 eye = cameraPosition;
    vec3 a = eye + ray * min(1.0, 30.0 / max(dist, 1.0)) + wind;
    vec3 b = eye + ray * min(1.0, 90.0 / max(dist, 1.0)) + wind * 0.6;
    float banks = fogNoise(a * vec3(0.05, 0.12, 0.05)) * 0.5 + fogNoise(b * vec3(0.022, 0.06, 0.022)) * 0.5;
    float thick = mix(1.0, 0.3 + banks * banks * 2.7, ${f(mood.banks)});
    float fo = 1.0 - exp(-pow(max(dist - 4.0, 0.0) / fogFar, 1.35) * thick);
    float low = max(vWorldFogY(ray), 0.0);
    return max(fo, exp(-low / 1.4) * smoothstep(4.0, 40.0, dist) * smoothstep(0.3, 0.75, banks) * ${f(mood.mist)});
  }
#endif`;
  // Bodennebel: Höhe über der mittleren Geländehöhe des Dioramas
  THREE.ShaderChunk.fog_pars_fragment = THREE.ShaderChunk.fog_pars_fragment.replace('float fogAmount', 'float vWorldFogY(vec3 ray){ return cameraPosition.y + ray.y - (' + groundY.toFixed(2) + '); }\n  float fogAmount');
  THREE.ShaderChunk.fog_fragment = `
#ifdef USE_FOG
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogTint(normalize(vFogRay)), fogAmount(vFogRay));
#endif`;
}

// ---------- Himmel ----------
export function makeSky() {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { zenith: { value: new THREE.Color() }, horizon: { value: new THREE.Color() }, sunColor: { value: new THREE.Color() }, uSun: U.sun },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }',
    fragmentShader: `uniform vec3 zenith, horizon, sunColor, uSun; varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir);
        float t = pow(clamp(d.y, 0.0, 1.0), 0.55);
        vec3 c = mix(horizon, zenith, t);
        float s = max(dot(d, uSun), 0.0);
        c += sunColor * (pow(s, 8.0) * 0.35 + pow(s, 64.0) * 0.8) ;
        c += sunColor * smoothstep(0.9993, 0.9997, s) * 12.0;      // Sonnenscheibe, glüht im Nachbearbeiten
        c = mix(c, horizon * 0.92, smoothstep(0.0, -0.25, d.y));
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(800, 32, 16), material);
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;
  return mesh;
}

// ---------- Nachbearbeitung: Glühen, ACES, Farbstimmung, Vignette, Korn ----------
const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const pass = (fragmentShader, uniforms) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false });

export function makePost(renderer) {
  const scene = new THREE.Scene(), camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  quad.frustumCulled = false;
  scene.add(quad);
  const rt = (samples = 0) => new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples });
  let main = rt(4);
  const down = [rt(), rt(), rt(), rt(), rt()], up = [rt(), rt(), rt(), rt()];
  const bright = pass(`uniform sampler2D map; uniform vec2 px; uniform float cut; varying vec2 vUv;
    void main(){
      vec3 c = vec3(0.0);
      for (int i = 0; i < 4; i++) c += texture2D(map, vUv + px * (vec2(mod(float(i), 2.0), floor(float(i) / 2.0)) - 0.5) * 2.0).rgb;
      c *= 0.25;
      float l = max(c.r, max(c.g, c.b));
      gl_FragColor = vec4(min(c * max(l - cut, 0.0) / max(l, 0.001), vec3(8.0)), 1.0);
    }`, { map: { value: null }, px: { value: new THREE.Vector2() }, cut: { value: 1.2 } });
  const blur = pass(`uniform sampler2D map, add; uniform vec2 px; uniform float mixAdd; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(map, vUv).rgb * 4.0;
      c += texture2D(map, vUv + px).rgb + texture2D(map, vUv - px).rgb + texture2D(map, vUv + vec2(px.x, -px.y)).rgb + texture2D(map, vUv - vec2(px.x, -px.y)).rgb;
      gl_FragColor = vec4(c / 8.0 + texture2D(add, vUv).rgb * mixAdd, 1.0);
    }`, { map: { value: null }, add: { value: null }, px: { value: new THREE.Vector2() }, mixAdd: { value: 0 } });
  const final = pass(`uniform sampler2D map, glow; uniform float strength, exposure, time, warm, rich; uniform vec2 px; uniform vec3 lift; varying vec2 vUv;
    vec3 aces(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
    void main(){
      vec2 d = vUv - 0.5;
      vec3 c = texture2D(map, vUv).rgb;
      if (rich > 0.5) {
        // ein Hauch Farbsaum am Rand, feine Blätter etwas schärfer
        vec2 fringe = d * dot(d, d) * 0.005;
        c.r = texture2D(map, vUv + fringe).r;
        c.b = texture2D(map, vUv - fringe).b;
        vec3 around = (texture2D(map, vUv + vec2(px.x, 0.0)).rgb + texture2D(map, vUv - vec2(px.x, 0.0)).rgb + texture2D(map, vUv + vec2(0.0, px.y)).rgb + texture2D(map, vUv - vec2(0.0, px.y)).rgb) * 0.25;
        c = max(c + clamp(c - around, -0.1, 0.1) * 0.45, 0.0);
      }
      c += texture2D(glow, vUv).rgb * strength;
      c = aces(c * exposure);
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c = mix(vec3(l), c, 1.08);
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.22);
      c *= vec3(1.0 + warm, 1.0, 1.0 - warm);
      c += lift * (1.0 - l) * (1.0 - l);
      c *= 1.0 - dot(d, d) * 0.6;
      c = pow(c, vec3(1.0 / 2.2));
      c += (fract(sin(dot(gl_FragCoord.xy + time, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 110.0;
      gl_FragColor = vec4(c, 1.0);
    }`, { map: { value: null }, glow: { value: null }, strength: { value: 0.5 }, exposure: { value: 1 }, time: { value: 0 }, warm: { value: 0 }, rich: { value: 1 },
    px: { value: new THREE.Vector2() }, lift: { value: new THREE.Vector3() } });

  const draw = (material, target) => { quad.material = material; renderer.setRenderTarget(target); renderer.render(scene, camera); };
  let bloom = true, strength = 0.5;
  return {
    final: final.uniforms,
    bright: bright.uniforms,
    get target() { return main; },
    set strength(v) { strength = v; },
    resize(w, h, samples, wantBloom) {
      bloom = wantBloom;
      if (main.samples !== samples) { main.dispose(); main = rt(samples); }
      main.setSize(w, h);
      final.uniforms.px.value.set(1 / w, 1 / h);
      final.uniforms.rich.value = wantBloom ? 1 : 0;
      down.forEach((t, i) => t.setSize(Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1))));
      up.forEach((t, i) => t.setSize(Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1))));
    },
    render(time) {
      if (bloom) {
        bright.uniforms.map.value = main.texture;
        bright.uniforms.px.value.set(0.5 / main.width, 0.5 / main.height);
        draw(bright, down[0]);
        const u = blur.uniforms;
        u.mixAdd.value = 0;
        u.add.value = down[0].texture;
        for (let i = 1; i < down.length; i++) {
          u.map.value = down[i - 1].texture;
          u.px.value.set(1 / down[i - 1].width, 1 / down[i - 1].height);
          draw(blur, down[i]);
        }
        for (let i = up.length - 1; i >= 0; i--) {
          const from = i === up.length - 1 ? down[down.length - 1] : up[i + 1];
          u.map.value = from.texture;
          u.add.value = down[i].texture;
          u.mixAdd.value = 0.8;
          u.px.value.set(1 / from.width, 1 / from.height);
          draw(blur, up[i]);
        }
      }
      final.uniforms.map.value = main.texture;
      final.uniforms.glow.value = bloom ? up[0].texture : main.texture;
      final.uniforms.strength.value = bloom ? strength : 0;
      final.uniforms.time.value = time % 10;
      draw(final, null);
    },
  };
}

// ---------- Blätter: auf Canvas gemalt, je Krone eingefärbt ----------
function rng(seed) {
  let s = seed >>> 0;
  const r = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  r.range = (a, b) => a + r() * (b - a);
  return r;
}
export const makeRng = rng;

/** Eine Laubtextur (Blätterbüschel, grau-grün, wird je Karte eingefärbt). */
export function leafTexture() {
  const r = rng(77);
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const shade = (v) => `rgb(${v * 0.96 | 0},${v | 0},${v * 0.84 | 0})`;
  const leaf = (x, y, len, wide, a, v) => {
    g.save(); g.translate(x, y); g.rotate(a);
    g.fillStyle = shade(v);
    g.beginPath(); g.moveTo(0, 0);
    g.quadraticCurveTo(wide, len * 0.45, 0, len);
    g.quadraticCurveTo(-wide, len * 0.45, 0, 0);
    g.fill();
    g.strokeStyle = shade(Math.min(255, v + 35));
    g.lineWidth = Math.max(1, wide * 0.08);
    g.beginPath(); g.moveTo(0, 2); g.lineTo(0, len * 0.85); g.stroke();
    g.restore();
  };
  // ein paar Zweige, dann Blätter von dunkel (innen/unten) nach hell (außen/oben)
  g.strokeStyle = shade(70); g.lineCap = 'round';
  for (let k = 0; k < 6; k++) {
    g.lineWidth = r.range(3, 7);
    g.beginPath(); g.moveTo(S / 2, S * 0.95);
    g.quadraticCurveTo(S / 2 + r.range(-90, 90), S * 0.6, S / 2 + r.range(-190, 190), r.range(S * 0.12, S * 0.5)); g.stroke();
  }
  const n = 330;
  for (let i = 0; i < n; i++) {
    const a = r() * Math.PI * 2, rr = Math.sqrt(r()) * S * 0.4;
    const x = S / 2 + Math.cos(a) * rr, y = S / 2 + Math.sin(a) * rr * 0.92, k = r.range(0.7, 1.2);
    leaf(x, y, 48 * k, 17 * k, r.range(-1.4, 1.4) + Math.PI, 105 + (i / n) * 130 + r.range(-18, 18));
  }
  // Farbe in die durchsichtigen Pixel bluten lassen, sonst bekommen die Mipmaps dunkle Ränder
  const img = g.getImageData(0, 0, S, S), d = img.data;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 8) { d[i] = 140; d[i + 1] = 150; d[i + 2] = 120; d[i + 3] = 0; }
  const t = new THREE.DataTexture(new Uint8Array(d.buffer), S, S);
  t.flipY = false;
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** Laubmaterial: weiche Kanten (alpha to coverage), Wind, Durchscheinen gegen die Sonne, Blätter am Boden weichen aus. */
export function leafMaterial(map) {
  const material = new THREE.MeshLambertMaterial({ map, alphaTest: 0.42, side: THREE.DoubleSide, alphaToCoverage: true });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = U.time;
    shader.uniforms.uPlayer = U.player;
    shader.uniforms.uSun = U.sun;
    shader.vertexShader = 'uniform float uTime; uniform vec3 uPlayer; varying vec3 vWorld;\n' + shader.vertexShader
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = normalize(vec3(0.0, 0.0, 1.0) + vec3((uv.x - 0.5) * 0.8, (uv.y - 0.5) * 0.8, 0.0));')
      .replace('#include <project_vertex>', `
        vec4 wp = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
        float ph = wp.x * 0.7 + wp.y * 0.5 + wp.z * 0.9;
        float gust = 0.55 + 0.45 * sin(uTime * 0.31 + wp.x * 0.04);
        float sway = 0.05 + 0.02 * wp.y;
        wp.xyz += vec3(sin(uTime * 1.3 + ph), sin(uTime * 2.1 + ph * 1.7) * 0.35, cos(uTime * 1.05 + ph)) * sway * gust;
        vec2 away = wp.xz - uPlayer.xz;
        float near = (1.0 - smoothstep(0.3, 1.3, length(away))) * (1.0 - smoothstep(0.4, 1.8, wp.y - (uPlayer.y - 1.7)));
        wp.xz += normalize(away + 1e-4) * near * 0.4;
        vWorld = wp.xyz;
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;`)
      .replace('#include <worldpos_vertex>', 'vec4 worldPosition = wp;');
    shader.fragmentShader = 'uniform vec3 uSun; varying vec3 vWorld;\n' + shader.fragmentShader
      .replace('#include <alphatest_fragment>', `
        diffuseColor.a = (diffuseColor.a - alphaTest) / max(fwidth(diffuseColor.a), 0.001) + 0.5;
        if (diffuseColor.a < 0.5) discard;`)
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n normal *= faceDirection;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          vec3 ray = normalize(vWorld - cameraPosition);
          float through = pow(max(dot(ray, uSun), 0.0), 3.0);
          totalEmissiveRadiance += diffuseColor.rgb * vec3(1.1, 1.0, 0.5) * through * 0.45;
        }`);
  };
  material.customProgramCacheKey = () => 'pinnow-leaf';
  return material;
}

// ---------- Gras: Büschel aus Halmen, Wind in Wellen, weicht vor den Füßen aus ----------
export function clumpGeometry(r) {
  const pos = [], h = [], index = [];
  for (let b = 0; b < 7; b++) {
    const a = r() * Math.PI * 2, rr = r() * 0.22, x = Math.cos(a) * rr, z = Math.sin(a) * rr;
    const face = r() * Math.PI, wx = Math.cos(face) * 0.022, wz = Math.sin(face) * 0.022;
    const tall = r.range(0.55, 1.15), lx = r.range(-0.26, 0.26), lz = r.range(-0.26, 0.26);
    const v = pos.length / 3;
    for (const [t, w] of [[0, 1], [0.55, 0.75]]) {
      const cx = x + lx * t * t, cz = z + lz * t * t;
      pos.push(cx - wx * w, tall * t, cz - wz * w, cx + wx * w, tall * t, cz + wz * w);
      h.push(t, t);
    }
    pos.push(x + lx, tall * 0.96, z + lz);
    h.push(1);
    index.push(v, v + 1, v + 3, v, v + 3, v + 2, v + 2, v + 3, v + 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('h', new THREE.Float32BufferAttribute(h, 1));
  g.setIndex(index);
  return g;
}

export function grassMaterial() {
  const uniforms = Object.assign(THREE.UniformsUtils.merge([THREE.UniformsLib.fog, THREE.UniformsLib.lights]), {
    uTime: U.time, uPlayer: U.player, uSun: U.sun,
    sunColor: { value: new THREE.Color() }, sky: { value: new THREE.Color() }, ground: { value: new THREE.Color() },
    uPaint: { value: null }, uPaintSize: { value: 200 },
  });
  return new THREE.ShaderMaterial({
    fog: true, lights: true, side: THREE.DoubleSide, uniforms,
    vertexShader: `
      #include <common>
      #include <shadowmap_pars_vertex>
      attribute vec4 spot; attribute float h, lift, kind;
      uniform float uTime; uniform vec3 uPlayer; uniform sampler2D uPaint; uniform float uPaintSize;
      varying float vH, vTone, vKind; varying vec3 vAt; varying vec4 vPaint;
      #include <fog_pars_vertex>
      ${NOISE_GLSL}
      void main(){
        float c = cos(spot.z), s = sin(spot.z), size = spot.w;
        vec3 p = vec3(position.x * c - position.z * s, position.y, position.x * s + position.z * c) * vec3(0.9 + size * 0.2, size, 0.9 + size * 0.2);
        p.xz += spot.xy;
        float bend = h * h * size;
        float wave = noise2(spot.xy * 0.12 - vec2(uTime * 0.5, uTime * 0.28));
        p.x += (sin(uTime * 1.7 + spot.x * 1.3 + spot.y) * 0.05 + (wave - 0.35) * 0.32) * bend;
        p.z += (cos(uTime * 1.4 + spot.y * 1.1) * 0.05 + (wave - 0.5) * 0.15) * bend;
        vec2 away = p.xz - uPlayer.xz;
        float d = length(away);
        float feet = 1.0 - smoothstep(1.2, 2.6, abs(uPlayer.y - 1.7 - lift));
        float push = (1.0 - smoothstep(0.15, 1.1, d)) * feet;
        p.xz += away / max(d, 0.001) * push * h * size * 0.62;
        p.y *= 1.0 - push * 0.6 * h;
        p.y += lift;
        vH = h; vTone = noise2(spot.xy * 0.33) + (fract(spot.z * 7.0) - 0.5) * 0.45; vKind = kind;
        vPaint = texture2D(uPaint, spot.xy / uPaintSize + 0.5);
        vAt = p;
        vec4 worldPosition = vec4(p.x, lift + 0.05, p.z, 1.0);   // Schatten am Fuß des Halms, damit er nicht flackert
        vec3 transformedNormal = mat3(viewMatrix) * vec3(0.0, 1.0, 0.0);
        #include <shadowmap_vertex>
        vec4 mvPosition = viewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      #include <common>
      #include <packing>
      #include <lights_pars_begin>
      #include <shadowmap_pars_fragment>
      #include <shadowmask_pars_fragment>
      uniform vec3 uSun, sunColor, sky, ground; varying float vH, vTone, vKind; varying vec3 vAt; varying vec4 vPaint;
      #include <fog_pars_fragment>
      void main(){
        float tip = clamp(vH, 0.0, 1.0);
        // gepflegter Rasen satter, Wiese heller und zum Teil strohig
        vec3 lush = mix(vec3(0.07, 0.16, 0.035), vec3(0.2, 0.33, 0.07), smoothstep(0.2, 0.75, vTone));
        vec3 dry = mix(vec3(0.16, 0.2, 0.06), vec3(0.42, 0.38, 0.16), smoothstep(0.3, 0.9, vTone));
        vec3 c = mix(lush, dry, vKind);
        c = mix(c, vPaint.rgb * 0.75, vPaint.a * (0.55 + tip * 0.45));
        c *= 0.35 + tip * 0.9;
        float lit = getShadowMask();
        vec3 light = sky * 0.55 + ground * 0.2 + sunColor * max(uSun.y + 0.15, 0.0) * 0.6 * (0.4 + tip * 0.6) * lit;
        vec3 ray = normalize(vAt - cameraPosition);
        float through = pow(max(dot(ray, uSun), 0.0), 4.0);
        vec3 col = c * light + c * sunColor * through * tip * 1.2 * lit;
        gl_FragColor = vec4(col, 1.0);
        #include <fog_fragment>
      }`,
  });
}
