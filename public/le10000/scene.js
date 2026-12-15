/*
 * Table 3D du 10 000 : tapis, gobelet en cuir, cinq dés avec une vraie physique (cannon-es).
 * Repris du lanceur « Le gobelet », adapté au jeu en ligne :
 *
 * - le joueur dont c'est le tour secoue le gobelet à la souris ; à l'instant où il lâche,
 *   le lancer est SIMULÉ jusqu'à l'arrêt des dés, puis chaque dé est réorienté visuellement
 *   (une des 24 rotations du cube) pour que la face du dessus montre la valeur tirée par le serveur ;
 * - la simulation est enregistrée (positions à 60 i/s + sons) et rejouée à l'identique chez tous ;
 * - pendant qu'il secoue, la position de son gobelet est relayée : les autres voient les dés tinter ;
 * - les dés gardés quittent le tapis pour la réserve, sur le rebord de la table.
 */
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const V3 = THREE.Vector3;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2);

export const THEMES = {
  ivoire: { bg: '#efe4cc', pip: '#2b1e1a', one: '#c0392b', name: 'Ivoire' },
  corail: { bg: '#ef7a5d', pip: '#fff3e2', name: 'Corail' },
  menthe: { bg: '#86cfb0', pip: '#163a31', name: 'Menthe' },
  nuit: { bg: '#2c2344', pip: '#f2c14e', name: 'Nuit étoilée' }
};

/* ---------- constantes de la table ---------- */
const W = 22, D = 14, RAIL = 1.1, HOLD = 3.0, NDICE = 5;
const RAIL_TOP = 0.84;
const H_STEP = 1 / 120;
const REC_FPS = 60;
const MAX_STEPS = 1180; // < 600 images enregistrées
const KIND = ['dice', 'cup', 'felt', 'wall'];

const FACE_VALUES = [1, 6, 2, 5, 3, 4]; // +x -x +y -y +z -z
const FACE_N = [new V3(1, 0, 0), new V3(-1, 0, 0), new V3(0, 1, 0), new V3(0, -1, 0), new V3(0, 0, 1), new V3(0, 0, -1)];
const PIPS = { TL: [0.27, 0.27], TR: [0.73, 0.27], ML: [0.27, 0.5], MR: [0.73, 0.5], C: [0.5, 0.5], BL: [0.27, 0.73], BR: [0.73, 0.73] };
const LAYOUT = { 1: ['C'], 2: ['TL', 'BR'], 3: ['TL', 'C', 'BR'], 4: ['TL', 'TR', 'BL', 'BR'], 5: ['TL', 'TR', 'C', 'BL', 'BR'], 6: ['TL', 'TR', 'ML', 'MR', 'BL', 'BR'] };

/** Les 24 rotations du cube (ROTS[0] = identité). */
const ROTS = (() => {
  const out = [];
  for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) for (let c = 0; c < 4; c++) {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(a * Math.PI / 2, b * Math.PI / 2, c * Math.PI / 2));
    if (!out.some((o) => Math.abs(o.dot(q)) > 0.999)) out.push(q);
  }
  return out;
})();

export function createTable({ canvas, labelsEl, hooks = {}, reduced = false }) {
  const call = (name, ...args) => (hooks[name] ? hooks[name](...args) : undefined);

  /* ---------- rendu ---------- */
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  const ANISO = renderer.capabilities.getMaxAnisotropy();

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#1b1013');
  scene.fog = new THREE.Fog('#1b1013', 34, 70);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.32;

  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);
  const camTarget = new V3(0, 0, 0.4);

  const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.55, 0.88));
  composer.addPass(new OutputPass());

  /* ---------- lumières ---------- */
  scene.add(new THREE.HemisphereLight('#6f7fb4', '#2a1510', 0.55));
  const lamp = new THREE.SpotLight('#ffd6a0', 1100, 0, 0.62, 0.6, 2);
  lamp.position.set(1.5, 19, 2.5);
  lamp.target.position.set(0, 0, 0);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(2048, 2048);
  lamp.shadow.camera.near = 6; lamp.shadow.camera.far = 40;
  lamp.shadow.bias = -0.0004; lamp.shadow.normalBias = 0.03;
  scene.add(lamp, lamp.target);
  const rim = new THREE.DirectionalLight('#8fb0ff', 0.55);
  rim.position.set(-12, 9, -14);
  scene.add(rim);

  /* ---------- textures procédurales ---------- */
  function cv(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; }
  function tex(c, rep) {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = ANISO;
    if (rep) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep[0], rep[1]); }
    return t;
  }

  function woodCanvas() {
    const [c, g] = cv(1024, 1024);
    const tones = ['#5b3420', '#663b23', '#53301d', '#6b4027', '#5f3722', '#4f2d1b', '#684025', '#5a341f'];
    for (let p = 0; p < 8; p++) {
      const y0 = p * 128;
      g.fillStyle = tones[p]; g.fillRect(0, y0, 1024, 128);
      for (let i = 0; i < 70; i++) {
        const y = y0 + Math.random() * 128, a = Math.random() * 0.12;
        g.strokeStyle = Math.random() < 0.5 ? `rgba(30,14,6,${a})` : `rgba(160,100,60,${a * 0.7})`;
        g.lineWidth = rand(0.6, 2.4);
        g.beginPath();
        const ph = Math.random() * 6, amp = rand(1, 5), fr = rand(0.004, 0.012);
        for (let x = 0; x <= 1024; x += 16) { const yy = y + Math.sin(x * fr + ph) * amp; if (x) g.lineTo(x, yy); else g.moveTo(x, yy); }
        g.stroke();
      }
      if (Math.random() < 0.5) {
        const kx = rand(100, 900), ky = y0 + rand(30, 98);
        const kg = g.createRadialGradient(kx, ky, 1, kx, ky, 22);
        kg.addColorStop(0, 'rgba(30,12,4,.55)'); kg.addColorStop(1, 'rgba(30,12,4,0)');
        g.fillStyle = kg; g.beginPath(); g.ellipse(kx, ky, 34, 12, 0, 0, 7); g.fill();
      }
      g.fillStyle = 'rgba(15,6,2,.7)'; g.fillRect(0, y0, 1024, 3);
      g.fillStyle = 'rgba(200,140,90,.08)'; g.fillRect(0, y0 + 3, 1024, 2);
    }
    return c;
  }

  function feltCanvas() {
    const S = 60, [c, g] = cv(W * S, D * S);
    g.fillStyle = '#1d5a4d'; g.fillRect(0, 0, c.width, c.height);
    const lg = g.createRadialGradient(c.width / 2, c.height / 2, 50, c.width / 2, c.height / 2, c.width * 0.6);
    lg.addColorStop(0, 'rgba(70,150,125,.22)'); lg.addColorStop(1, 'rgba(0,0,0,.25)');
    g.fillStyle = lg; g.fillRect(0, 0, c.width, c.height);
    for (let i = 0; i < 26000; i++) {
      g.fillStyle = Math.random() < 0.5 ? 'rgba(0,0,0,.09)' : 'rgba(150,220,195,.06)';
      g.fillRect(Math.random() * c.width, Math.random() * c.height, 2, 2);
    }
    g.lineWidth = 1;
    for (let i = 0; i < 2500; i++) {
      const x = Math.random() * c.width, y = Math.random() * c.height, a = Math.random() * 6.3;
      g.strokeStyle = 'rgba(160,230,205,.05)';
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * 7, y + Math.sin(a) * 7); g.stroke();
    }
    // couture
    const inset = 34, r = 40;
    g.setLineDash([16, 11]); g.lineWidth = 5; g.lineCap = 'round';
    g.strokeStyle = 'rgba(0,0,0,.25)';
    g.beginPath(); g.roundRect(inset + 2, inset + 3, c.width - inset * 2, c.height - inset * 2, r); g.stroke();
    g.strokeStyle = 'rgba(232,196,120,.7)';
    g.beginPath(); g.roundRect(inset, inset, c.width - inset * 2, c.height - inset * 2, r); g.stroke();
    g.setLineDash([]);
    // emblème central : « 10 000 » gravé dans le feutre
    const cx = c.width / 2, cy = c.height / 2;
    g.strokeStyle = 'rgba(10,40,34,.55)'; g.lineWidth = 8;
    g.beginPath(); g.arc(cx, cy, 190, 0, 7); g.stroke();
    g.strokeStyle = 'rgba(232,196,120,.22)'; g.lineWidth = 3; g.setLineDash([10, 10]);
    g.beginPath(); g.arc(cx, cy, 170, 0, 7); g.stroke(); g.setLineDash([]);
    g.fillStyle = 'rgba(10,40,34,.42)';
    g.beginPath();
    for (let i = 0; i < 16; i++) { const a = i / 16 * Math.PI * 2 - Math.PI / 2, rr = i % 2 ? 46 : 140; g.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr); }
    g.closePath(); g.fill();
    g.font = '400 96px "Lilita One", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = 'rgba(10,40,34,.5)'; g.fillText('10 000', cx + 3, cy + 5);
    g.fillStyle = 'rgba(232,196,120,.26)'; g.fillText('10 000', cx, cy);
    // motifs aux coins (face de 5)
    const corner = (x, y) => {
      g.fillStyle = 'rgba(10,40,34,.45)';
      g.beginPath(); g.roundRect(x - 44, y - 44, 88, 88, 16); g.fill();
      g.fillStyle = 'rgba(232,196,120,.25)';
      for (const [dx, dy] of [[-22, -22], [22, -22], [0, 0], [-22, 22], [22, 22]]) { g.beginPath(); g.arc(x + dx, y + dy, 7, 0, 7); g.fill(); }
    };
    corner(130, 130); corner(c.width - 130, 130); corner(130, c.height - 130); corner(c.width - 130, c.height - 130);
    return c;
  }

  function leatherCanvas() {
    const [c, g] = cv(512, 512);
    g.fillStyle = '#7c2c20'; g.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 9000; i++) {
      g.fillStyle = Math.random() < 0.5 ? 'rgba(0,0,0,.12)' : 'rgba(255,190,150,.05)';
      const s = rand(1, 3); g.fillRect(Math.random() * 512, Math.random() * 512, s, s);
    }
    for (let i = 0; i < 160; i++) {
      g.strokeStyle = 'rgba(30,6,3,.18)'; g.lineWidth = rand(0.5, 1.5);
      const x = Math.random() * 512, y = Math.random() * 512;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + rand(-4, 4), y + rand(10, 40)); g.stroke();
    }
    return c;
  }

  function bandCanvas() {
    const [c, g] = cv(1024, 64);
    g.fillStyle = '#4a1a12'; g.fillRect(0, 0, 1024, 64);
    for (let i = 0; i < 16; i++) {
      const x = i * 64 + 32;
      g.fillStyle = i % 2 ? '#d9a441' : '#e9c46a';
      g.beginPath(); g.moveTo(x, 10); g.lineTo(x + 20, 32); g.lineTo(x, 54); g.lineTo(x - 20, 32); g.closePath(); g.fill();
      g.fillStyle = '#4a1a12'; g.beginPath(); g.arc(x, 32, 5, 0, 7); g.fill();
      g.fillStyle = '#e9c46a'; g.beginPath(); g.arc(x + 32, 32, 3, 0, 7); g.fill();
    }
    g.fillStyle = '#d9a441'; g.fillRect(0, 2, 1024, 3); g.fillRect(0, 59, 1024, 3);
    return c;
  }

  function dotCanvas(inner, outer) {
    const [c, g] = cv(64, 64);
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, inner); gr.addColorStop(0.35, outer); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    return c;
  }

  /* ---------- table, plateau, décor ---------- */
  const woodC = woodCanvas();
  const tableTop = new THREE.Mesh(new THREE.PlaneGeometry(110, 110),
    new THREE.MeshStandardMaterial({ map: tex(woodC, [7, 7]), roughness: 0.78, color: '#c9a184' }));
  tableTop.rotation.x = -Math.PI / 2; tableTop.position.y = -0.35; tableTop.receiveShadow = true;
  scene.add(tableTop);

  const feltMat = new THREE.MeshPhysicalMaterial({ roughness: 0.96, sheen: 1, sheenRoughness: 0.6, sheenColor: new THREE.Color('#6fc7a6') });
  const paintFelt = () => { feltMat.map = tex(feltCanvas()); feltMat.needsUpdate = true; };
  paintFelt();
  if (document.fonts && document.fonts.load) document.fonts.load('96px "Lilita One"').then(paintFelt).catch(() => {});
  const felt = new THREE.Mesh(new THREE.PlaneGeometry(W, D), feltMat);
  felt.rotation.x = -Math.PI / 2; felt.receiveShadow = true;
  scene.add(felt);

  function rrect(w, h, r) {
    const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
    s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
    return s;
  }
  {
    const outer = rrect(W + RAIL * 2, D + RAIL * 2, 1.4);
    const hole = rrect(W, D, 0.5);
    outer.holes.push(new THREE.Path(hole.getPoints(12).reverse()));
    const geo = new THREE.ExtrudeGeometry(outer, { depth: 1.05, bevelEnabled: true, bevelThickness: 0.14, bevelSize: 0.12, bevelSegments: 4, curveSegments: 12 });
    geo.rotateX(-Math.PI / 2); geo.translate(0, -0.35, 0);
    const frame = new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial({ map: tex(woodC, [0.07, 0.07]), color: '#a9724f', roughness: 0.45, clearcoat: 0.5, clearcoatRoughness: 0.35 }));
    frame.castShadow = frame.receiveShadow = true;
    scene.add(frame);
    const stud = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 10), new THREE.MeshStandardMaterial({ color: '#e0b25a', metalness: 1, roughness: 0.3 }));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const s = stud.clone(); s.position.set(sx * (W / 2 + RAIL / 2), 0.82, sz * (D / 2 + RAIL / 2)); s.scale.y = 0.5; scene.add(s);
    }
  }

  // bougie
  const flame = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex(dotCanvas('rgba(255,250,220,1)', 'rgba(255,150,40,.85)')), color: new THREE.Color(6, 3.2, 1.2), depthWrite: false, blending: THREE.AdditiveBlending }));
  const candleLight = new THREE.PointLight('#ff9a3c', 22, 22, 2);
  {
    const g = new THREE.Group(); g.position.set(-9.5, -0.35, -11.2);
    const holder = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.15, 0.22, 32), new THREE.MeshStandardMaterial({ color: '#c99a46', metalness: 1, roughness: 0.35 }));
    holder.position.y = 0.11;
    const wax = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.5, 2.6, 32), new THREE.MeshStandardMaterial({ color: '#efe2c4', roughness: 0.6, emissive: '#ff8a3a', emissiveIntensity: 0.06 }));
    wax.position.y = 1.52;
    const wick = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.25), new THREE.MeshBasicMaterial({ color: '#1a1010' }));
    wick.position.y = 2.95;
    flame.position.y = 3.3; flame.scale.set(0.55, 1.0, 1);
    candleLight.position.y = 3.4;
    for (const m of [holder, wax]) { m.castShadow = true; m.receiveShadow = true; }
    g.add(holder, wax, wick, flame, candleLight);
    scene.add(g);
  }
  // piles de jetons
  {
    const gm = new THREE.MeshStandardMaterial({ color: '#d9a944', metalness: 1, roughness: 0.32 });
    const rm = new THREE.MeshStandardMaterial({ color: '#b8402f', roughness: 0.5 });
    const geo = new THREE.CylinderGeometry(0.62, 0.62, 0.16, 40);
    const stacks = [[14.2, -3.2, 6, gm], [15.4, -1.9, 3, rm], [14.6, -0.6, 4, gm]];
    for (const [x, z, n, m] of stacks) for (let i = 0; i < n; i++) {
      const c = new THREE.Mesh(geo, m); c.position.set(x + rand(-0.05, 0.05), -0.27 + i * 0.165, z + rand(-0.05, 0.05));
      c.castShadow = c.receiveShadow = true; scene.add(c);
    }
  }
  // cône de lumière et poussières
  {
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { col: { value: new THREE.Color('#ffcf94') }, op: { value: 0.085 } },
      vertexShader: 'varying vec2 vUv;varying vec3 vN;varying vec3 vV;void main(){vUv=uv;vec4 mv=modelViewMatrix*vec4(position,1.);vN=normalize(normalMatrix*normal);vV=normalize(-mv.xyz);gl_Position=projectionMatrix*mv;}',
      fragmentShader: 'uniform vec3 col;uniform float op;varying vec2 vUv;varying vec3 vN;varying vec3 vV;void main(){float f=pow(abs(dot(vN,vV)),2.);float h=smoothstep(0.,.45,vUv.y)*smoothstep(1.,.55,vUv.y);gl_FragColor=vec4(col*f*h*op,1.);}'
    });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(11, 19, 48, 1, true), mat);
    cone.position.set(1.2, 9.5, 2.2);
    scene.add(cone);
  }
  const DUST = 260;
  const dustGeo = new THREE.BufferGeometry();
  const dustPos = new Float32Array(DUST * 3), dustSeed = new Float32Array(DUST);
  for (let i = 0; i < DUST; i++) {
    dustPos[i * 3] = rand(-11, 11); dustPos[i * 3 + 1] = rand(1, 15); dustPos[i * 3 + 2] = rand(-8, 9); dustSeed[i] = Math.random() * 100;
  }
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  scene.add(new THREE.Points(dustGeo, new THREE.PointsMaterial({ size: 0.09, map: tex(dotCanvas('rgba(255,240,210,1)', 'rgba(255,200,140,.4)')), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, color: '#ffdcae', opacity: 0.7 })));

  /* ---------- dés : matériaux ---------- */
  function faceTextures(v, th) {
    const s = 256, [c, g] = cv(s, s), [b, bg] = cv(s, s);
    g.fillStyle = th.bg; g.fillRect(0, 0, s, s);
    const gr = g.createRadialGradient(s * 0.4, s * 0.38, s * 0.1, s / 2, s / 2, s * 0.75);
    gr.addColorStop(0, 'rgba(255,255,255,.08)'); gr.addColorStop(1, 'rgba(0,0,0,.14)');
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
    bg.fillStyle = '#fff'; bg.fillRect(0, 0, s, s);
    const r = v === 1 ? s * 0.12 : s * 0.085;
    for (const k of LAYOUT[v]) {
      const [px, py] = PIPS[k], x = px * s, y = py * s;
      const col = v === 1 && th.one ? th.one : th.pip;
      g.fillStyle = 'rgba(255,255,255,.35)'; g.beginPath(); g.arc(x + r * 0.1, y + r * 0.14, r * 1.06, 0, 7); g.fill();
      g.fillStyle = col; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      const ig = g.createRadialGradient(x - r * 0.3, y - r * 0.35, r * 0.1, x, y, r);
      ig.addColorStop(0, 'rgba(0,0,0,.35)'); ig.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = ig; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      const bgr = bg.createRadialGradient(x, y, 0, x, y, r * 1.05);
      bgr.addColorStop(0, '#222'); bgr.addColorStop(0.75, '#444'); bgr.addColorStop(1, '#fff');
      bg.fillStyle = bgr; bg.beginPath(); bg.arc(x, y, r * 1.05, 0, 7); bg.fill();
    }
    return { map: tex(c), bump: new THREE.CanvasTexture(b) };
  }
  const matCache = {};
  function matsFor(key) {
    if (matCache[key]) return matCache[key];
    const th = THEMES[key] || THEMES.ivoire;
    const dark = key === 'nuit';
    return (matCache[key] = FACE_VALUES.map((v) => {
      const { map, bump } = faceTextures(v, th);
      return new THREE.MeshPhysicalMaterial({ map, bumpMap: bump, bumpScale: 2.2, roughness: dark ? 0.3 : 0.38, clearcoat: 0.7, clearcoatRoughness: 0.22, sheen: dark ? 0.4 : 0, sheenColor: new THREE.Color('#8f7cff') });
    }));
  }
  const dieGeo = new RoundedBoxGeometry(1, 1, 1, 5, 0.13);

  /* ---------- physique ---------- */
  const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -50, 0) });
  world.allowSleep = true;
  world.solver.iterations = 16;
  const mDice = new CANNON.Material('dice'), mFelt = new CANNON.Material('felt'), mWall = new CANNON.Material('wall'), mCup = new CANNON.Material('cup');
  world.addContactMaterial(new CANNON.ContactMaterial(mDice, mFelt, { friction: 0.5, restitution: 0.3 }));
  world.addContactMaterial(new CANNON.ContactMaterial(mDice, mDice, { friction: 0.24, restitution: 0.26 }));
  world.addContactMaterial(new CANNON.ContactMaterial(mDice, mWall, { friction: 0.15, restitution: 0.38 }));
  world.addContactMaterial(new CANNON.ContactMaterial(mDice, mCup, { friction: 0.1, restitution: 0.45 }));

  const ground = new CANNON.Body({ type: CANNON.Body.STATIC, material: mFelt, shape: new CANNON.Plane() });
  ground.quaternion.setFromEuler(-Math.PI / 2, 0, 0); ground.kind = 'felt';
  world.addBody(ground);
  for (const [x, z, hx, hz] of [[W / 2 + 1, 0, 1, D / 2 + 2], [-W / 2 - 1, 0, 1, D / 2 + 2], [0, D / 2 + 1, W / 2 + 2, 1], [0, -D / 2 - 1, W / 2 + 2, 1]]) {
    const b = new CANNON.Body({ type: CANNON.Body.STATIC, material: mWall, shape: new CANNON.Box(new CANNON.Vec3(hx, 25, hz)) });
    b.position.set(x, 25, z); b.kind = 'wall'; world.addBody(b);
  }
  {
    const ceil = new CANNON.Body({ type: CANNON.Body.STATIC, material: mWall, shape: new CANNON.Box(new CANNON.Vec3(W, 1, D)) });
    ceil.position.set(0, 26, 0); ceil.kind = 'wall'; world.addBody(ceil);
  }

  /* ---------- son (synthèse modale du lanceur) ---------- */
  let ac = null, master = null, verb = null, noise = null, air = null, voices = 0;
  let muted = false;
  const lastKind = {};
  function makeIR(sec) {
    const len = Math.floor(ac.sampleRate * sec), ir = ac.createBuffer(2, len, ac.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c); let lp = 0;
      for (let i = 0; i < len; i++) { lp = lp * 0.55 + (Math.random() * 2 - 1) * 0.45; d[i] = lp * (1 - i / len) ** 3.4; }
    }
    return ir;
  }
  function initAudio() {
    try {
      if (!ac) {
        ac = new (window.AudioContext || window.webkitAudioContext)();
        const comp = ac.createDynamicsCompressor();
        comp.threshold.value = -22; comp.knee.value = 16; comp.ratio.value = 3.5; comp.attack.value = 0.004; comp.release.value = 0.22;
        const soft = ac.createBiquadFilter(); soft.type = 'lowpass'; soft.frequency.value = 6000; soft.Q.value = 0.4;
        master = ac.createGain(); master.gain.value = muted ? 0 : 0.75;
        master.connect(soft).connect(comp).connect(ac.destination);
        const conv = ac.createConvolver(); conv.buffer = makeIR(1.4);
        verb = ac.createGain(); verb.gain.value = 0.2;
        verb.connect(conv).connect(master);
        let len = Math.floor(ac.sampleRate * 0.03); noise = ac.createBuffer(1, len, ac.sampleRate);
        let d = noise.getChannelData(0); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2;
        len = Math.floor(ac.sampleRate * 0.5); air = ac.createBuffer(1, len, ac.sampleRate);
        d = air.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      }
      if (ac.state === 'suspended') ac.resume().catch(() => {});
    } catch { ac = null; }
  }
  const SND = {
    dice: { modes: [[1750, 0.06, 1], [2890, 0.042, 0.42], [4400, 0.028, 0.16]], tf: 3000, tt: 'bandpass', tn: 0.3, g: 0.15, gap: 0.011, wet: 0.55 },
    cup: { modes: [[240, 0.12, 1], [575, 0.075, 0.42], [1120, 0.045, 0.16]], tf: 1100, tt: 'lowpass', tn: 0.55, g: 0.26, gap: 0.014, wet: 0.35 },
    felt: { modes: [[110, 0.1, 1], [228, 0.06, 0.3]], tf: 480, tt: 'lowpass', tn: 0.7, g: 0.36, gap: 0.02, wet: 0.25 },
    wall: { modes: [[410, 0.15, 1], [960, 0.085, 0.38], [2000, 0.05, 0.14]], tf: 1500, tt: 'bandpass', tn: 0.4, g: 0.24, gap: 0.02, wet: 0.45 }
  };
  function hit(kind, vel, x) {
    if (!ac || muted || voices > 16) return;
    const p = SND[kind] || SND.felt, now = ac.currentTime;
    if (now - (lastKind[kind] || 0) < p.gap) return;
    const amp = Math.min(1, (vel / 11) ** 1.4) * p.g;
    if (amp < 0.004) return;
    lastKind[kind] = now;
    const out = ac.createGain(); out.gain.value = amp;
    let tail = out;
    if (ac.createStereoPanner) { const pan = ac.createStereoPanner(); pan.pan.value = clamp(x / (W / 2), -1, 1) * 0.55; out.connect(pan); tail = pan; }
    tail.connect(master);
    const send = ac.createGain(); send.gain.value = p.wet; tail.connect(send).connect(verb);
    const pj = rand(0.93, 1.07) * (1 + Math.min(vel, 12) * 0.004);
    let end = 0;
    for (const [f, dcy, rel] of p.modes) {
      const o = ac.createOscillator(), g = ac.createGain(), d = dcy * rand(0.85, 1.15);
      o.frequency.value = f * pj * rand(0.985, 1.015);
      g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(rel, now + 0.0015); g.gain.exponentialRampToValueAtTime(0.0001, now + d);
      o.connect(g).connect(out); o.start(now); o.stop(now + d + 0.02);
      end = Math.max(end, d);
    }
    const src = ac.createBufferSource(); src.buffer = noise; src.playbackRate.value = rand(0.8, 1.2);
    const f = ac.createBiquadFilter(); f.type = p.tt; f.frequency.value = p.tf; f.Q.value = 0.8;
    const ng = ac.createGain(); ng.gain.value = p.tn;
    src.connect(f).connect(ng).connect(out); src.start(now);
    voices++; setTimeout(() => voices--, (end + 0.06) * 1000);
  }
  function whoosh(k) {
    if (!ac || muted) return;
    const now = ac.currentTime, dur = 0.42;
    const s = ac.createBufferSource(); s.buffer = air;
    const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.1;
    f.frequency.setValueAtTime(280, now); f.frequency.exponentialRampToValueAtTime(1300, now + dur * 0.55);
    const g = ac.createGain();
    g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(0.05 * k, now + 0.09); g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    s.connect(f).connect(g); g.connect(master); g.connect(verb); s.start(now); s.stop(now + dur);
  }
  function chime(special) {
    if (!ac || muted) return;
    const now = ac.currentTime, notes = special ? [784, 988, 1175, 1568] : [659, 988];
    notes.forEach((fr, i) => {
      const t = now + i * 0.085;
      for (const [m, a, d] of [[1, 1, 1.1], [2.76, 0.14, 0.3], [5.4, 0.04, 0.15]]) {
        const o = ac.createOscillator(), g = ac.createGain();
        o.frequency.value = fr * m;
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.045 * a, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
        o.connect(g); g.connect(master); g.connect(verb); o.start(t); o.stop(t + d + 0.05);
      }
    });
  }
  function thud() {
    if (!ac || muted) return;
    const now = ac.currentTime;
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(220, now); o.frequency.exponentialRampToValueAtTime(90, now + 0.35);
    g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(0.09, now + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);
    o.connect(g); g.connect(master); g.connect(verb); o.start(now); o.stop(now + 0.5);
  }
  function setMuted(m) {
    muted = m;
    if (master) master.gain.setTargetAtTime(m ? 0 : 0.75, ac.currentTime, 0.03);
  }

  let trauma = 0;
  const camBase = new V3();
  const puffTex = tex(dotCanvas('rgba(215,240,226,.95)', 'rgba(160,205,185,.4)'));
  const puffs = [];
  let puffI = 0;
  for (let i = 0; i < 40; i++) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: puffTex, transparent: true, depthWrite: false, opacity: 0 }));
    sp.visible = false; scene.add(sp); puffs.push({ sp, life: 0, s: 1, vx: 0, vz: 0 });
  }
  function puff(x, z, v) {
    if (reduced) return;
    const n = Math.min(5, 1 + Math.floor(v / 4));
    for (let i = 0; i < n; i++) {
      const p = puffs[puffI++ % puffs.length];
      p.life = 1; p.s = 0.45 + Math.min(v, 15) * 0.05;
      p.vx = rand(-1.4, 1.4); p.vz = rand(-1.4, 1.4);
      p.sp.position.set(x + rand(-0.35, 0.35), 0.12, z + rand(-0.35, 0.35)); p.sp.visible = true;
    }
  }
  /** Impact pendant le jeu en direct, ou noté dans l'enregistrement pendant la simulation. */
  function impact(kind, v, x, z) {
    hit(kind, v, x);
    if (kind === 'felt' || kind === 'wall') {
      if (v > 4) trauma = Math.min(1, trauma + v / 45);
      if (kind === 'felt' && v > 3) puff(x, z, v);
    }
  }
  let simRec = null;
  function onCollide(e) {
    if (phase === 'gather') return;
    const o = e.body, me = e.target;
    if (o.kind === 'dice' && o.id < me.id) return; // un seul son par paire de dés
    const v = Math.abs(e.contact.getImpactVelocityAlongNormal());
    if (v < 0.7) return;
    const kind = o.kind === 'dice' ? 'dice' : o.kind;
    if (simRec) {
      if (simRec.snd.length < 380) simRec.snd.push([simRec.frame, KIND.indexOf(kind), Math.round(v * 10), Math.round(me.position.x * 10), Math.round(me.position.z * 10)]);
      return;
    }
    hit(kind, v, me.position.x);
  }

  /* ---------- gobelet ---------- */
  const cup = { hold: HOLD, R: 1.5, H: 3, body: null, group: null, lid: null, slots: [], P: new V3(0, HOLD + 1.5, D / 2 - 3), Q: new THREE.Quaternion(), base: new V3(), fade: 1, n: 0 };
  const leatherTex = tex(leatherCanvas(), [3, 1]);
  const bandTex = tex(bandCanvas(), [2, 1]);
  const brass = new THREE.MeshStandardMaterial({ color: '#e0b25a', metalness: 1, roughness: 0.28 });
  const CUP_EXTRA = { r: 0.55, h: 0.7 }; // gobelet « moyen » du lanceur

  function cupDims(n) {
    const R = clamp(1.25 + 0.11 * n, 1.3, 2.55) + CUP_EXTRA.r;
    const rr = R - 0.66;
    const ring = rr < 0.5 ? 1 : Math.max(2, Math.floor(2 * Math.PI * rr / 1.38));
    const center = rr > 1.3 ? 1 : 0;
    const slots = [];
    let layer = 0;
    while (slots.length < n) {
      const left = n - slots.length, y = 0.85 + layer * 1.12, off = layer * 0.6;
      if (left === 1) { slots.push(new V3(rand(-0.2, 0.2), y, rand(-0.2, 0.2))); break; }
      const m = Math.min(ring, left - (center && left > ring ? 1 : 0));
      for (let i = 0; i < m; i++) { const a = off + i / m * Math.PI * 2; slots.push(new V3(Math.cos(a) * rr, y, Math.sin(a) * rr)); }
      if (center && slots.length < n) slots.push(new V3(0, y, 0));
      layer++;
    }
    const H = Math.max(2.9, 0.85 + layer * 1.12 + 1.35) + CUP_EXTRA.h;
    return { R, H, slots };
  }

  function buildCup(n) {
    if (cup.n === n && cup.body) return;
    if (cup.body) world.removeBody(cup.body);
    if (cup.group) scene.remove(cup.group);
    const { R, H, slots } = cupDims(n);
    Object.assign(cup, { R, H, slots, n, hold: HOLD + CUP_EXTRA.r * 0.5 });
    const body = new CANNON.Body({ type: CANNON.Body.KINEMATIC, material: mCup });
    body.allowSleep = false; body.kind = 'cup';
    body.addShape(new CANNON.Cylinder(R + 0.25, R + 0.25, 0.5, 18), new CANNON.Vec3(0, 0.02, 0));
    const N = 16, wt = 0.45;
    for (let i = 0; i < N; i++) {
      const a = i / N * Math.PI * 2, rc = R + wt / 2;
      const hw = (R + wt) * Math.tan(Math.PI / N) + 0.06;
      const q = new CANNON.Quaternion(); q.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), Math.PI / 2 - a);
      body.addShape(new CANNON.Box(new CANNON.Vec3(hw, H / 2 + 0.1, wt / 2)), new CANNON.Vec3(Math.cos(a) * rc, H / 2, Math.sin(a) * rc), q);
    }
    const lid = new CANNON.Cylinder(R + 0.45, R + 0.45, 0.6, 18);
    body.addShape(lid, new CANNON.Vec3(0, H + 0.3, 0));
    cup.lid = lid;
    lid.collisionResponse = false;
    body.collisionResponse = false;
    world.addBody(body);
    cup.body = body;

    const t = 0.2, oR = R + t;
    const prof = [
      [0.001, 0], [oR - 0.12, 0], [oR, 0.1], [oR + 0.12, H - 0.05], [oR + 0.13, H], [R + 0.06, H + 0.02], [R + 0.04, H - 0.08], [R - 0.02, 0.45], [R - 0.2, 0.3], [0.001, 0.3]
    ].map(([x, y]) => new THREE.Vector2(x, y));
    const leather = new THREE.MeshPhysicalMaterial({ map: leatherTex, color: '#c98f80', roughness: 0.62, clearcoat: 0.25, clearcoatRoughness: 0.6, side: THREE.DoubleSide, sheen: 0.3, sheenColor: new THREE.Color('#ffb48a') });
    const shell = new THREE.Mesh(new THREE.LatheGeometry(prof, 64), leather);
    shell.castShadow = true; shell.receiveShadow = true;
    cup.shell = shell;
    const g = new THREE.Group(); g.add(shell);
    const ringTop = new THREE.Mesh(new THREE.TorusGeometry(oR + 0.12, 0.085, 12, 64), brass);
    ringTop.rotation.x = Math.PI / 2; ringTop.position.y = H; ringTop.castShadow = true;
    const ringBot = new THREE.Mesh(new THREE.TorusGeometry(oR + 0.02, 0.07, 12, 64), brass);
    ringBot.rotation.x = Math.PI / 2; ringBot.position.y = 0.14;
    const by = H * 0.52, bh = 0.62, br = oR + 0.12 * (by / H) + 0.025;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(br + 0.006, br - 0.006, bh, 64, 1, true),
      new THREE.MeshStandardMaterial({ map: bandTex, metalness: 0.35, roughness: 0.45 }));
    cup.mats = [leather, band.material, brass.clone()];
    ringTop.material = ringBot.material = cup.mats[2];
    band.position.y = by;
    const bandRim = (y) => { const m = new THREE.Mesh(new THREE.TorusGeometry(br + 0.01, 0.035, 8, 64), cup.mats[2]); m.rotation.x = Math.PI / 2; m.position.y = y; return m; };
    g.add(ringTop, ringBot, band, bandRim(by + bh / 2), bandRim(by - bh / 2));
    scene.add(g);
    cup.group = g; cup.fade = 1;
    cup.P.y = cup.hold + H / 2;
    syncCupBody(0);
    body.position.copy(cup.base); body.quaternion.copy(cup.Q);
  }

  /* ---------- état ---------- */
  let phase = 'rest'; // rest | gather | hold | play
  let local = false; // le lancer en cours est le mien (souris) ou celui d'un autre (réseau)
  let active = []; // dés du lancer en cours
  let shake = 0, mix = 0, mixFull = false, shakePh = 0, pressT = 0, pointerHeld = false;
  let gatherT = 0, releasePending = false;
  let values = null; // valeurs tirées par le serveur pour le lancer en cours
  let throwWhenValues = false;
  let mode = { canRoll: false, canPick: false };
  let theme = 'ivoire';
  let play = null; // relecture en cours
  let lastCupSent = 0;
  const tilt = { t: -1, dir: new V3(0, 0, -1) };
  const mouseGoal = new V3(0, 0, D / 2 - 3.5);
  let auto = null;
  const trail = [];
  const labelInfo = new Map(); // id -> { text, cls }

  const ringGeo = new THREE.RingGeometry(0.66, 0.8, 48);
  const dice = [];
  for (let i = 0; i < NDICE; i++) {
    const body = new CANNON.Body({ mass: 1, material: mDice, shape: new CANNON.Box(new CANNON.Vec3(0.5, 0.5, 0.5)), linearDamping: 0.06, angularDamping: 0.08 });
    body.sleepSpeedLimit = 0.28; body.sleepTimeLimit = 0.2; body.kind = 'dice';
    body.addEventListener('collide', onCollide);
    const mesh = new THREE.Mesh(dieGeo, matsFor(theme));
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.die = i;
    scene.add(mesh);
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.7, 0.55), transparent: true, opacity: 0, depthWrite: false, toneMapped: false }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.015; ring.visible = false;
    scene.add(ring);
    const label = document.createElement('div'); label.className = 'lbl'; labelsEl.appendChild(label);
    const d = { id: i, body, mesh, ring, label, r: 0, inWorld: false, where: 'felt', drive: 'body', tween: null, from: new V3(), fromQ: new THREE.Quaternion(), toQ: new THREE.Quaternion(), saved: null, slot: -1, ringOn: 0 };
    dice.push(d);
  }

  function addToWorld(d) { if (!d.inWorld) { world.addBody(d.body); d.inWorld = true; } }
  function removeFromWorld(d) { if (d.inWorld) { world.removeBody(d.body); d.inWorld = false; } }

  /* ---------- orientation ---------- */
  const qq = new THREE.Quaternion(), nV = new V3(), tmpV = new V3(), tmpQ = new THREE.Quaternion();
  const UP = new V3(0, 1, 0);
  function visualQ(d, bodyQ, out) { return out.set(bodyQ.x, bodyQ.y, bodyQ.z, bodyQ.w).multiply(ROTS[d.r]); }
  /** Valeur visible du dessus, en tenant compte de la réorientation. */
  function shownValue(d) {
    visualQ(d, d.body.quaternion, qq);
    let best = -2, val = 1;
    FACE_N.forEach((n, i) => { nV.copy(n).applyQuaternion(qq); if (nV.y > best) { best = nV.y; val = FACE_VALUES[i]; } });
    return val;
  }
  /** Face physique du dessus (repère du corps) et sa netteté. */
  function physicalUp(bodyQ) {
    qq.set(bodyQ.x, bodyQ.y, bodyQ.z, bodyQ.w);
    let best = -2, k = 0;
    FACE_N.forEach((n, i) => { nV.copy(n).applyQuaternion(qq); if (nV.y > best) { best = nV.y; k = i; } });
    return { k, best };
  }
  /** Choisit la réorientation qui montre `value` sur la face physique du dessus. */
  function remap(d, value) {
    const { k } = physicalUp(d.body.quaternion);
    const kv = FACE_VALUES.indexOf(value);
    const options = [];
    ROTS.forEach((R, idx) => { if (nV.copy(FACE_N[kv]).applyQuaternion(R).dot(FACE_N[k]) > 0.99) options.push(idx); });
    d.r = options[Math.floor(Math.random() * options.length)];
  }
  /** Orientation de corps qui montre `value` sur le dessus, tournée de `yaw`. */
  function orientFor(d, value, yaw, out) {
    const kv = FACE_VALUES.indexOf(value);
    const vis = new THREE.Quaternion().setFromUnitVectors(FACE_N[kv], UP);
    vis.premultiply(new THREE.Quaternion().setFromAxisAngle(UP, yaw));
    return out.copy(vis).multiply(ROTS[d.r].clone().invert());
  }
  function flatten(d, out) {
    // garde la valeur visible, redresse le dé et ne garde que son orientation autour de la verticale
    return orientFor(d, shownValue(d), Math.round(new THREE.Euler().setFromQuaternion(new THREE.Quaternion().copy(d.body.quaternion), 'YXZ').y / (Math.PI / 2)) * Math.PI / 2, out);
  }

  /* ---------- emplacements : rangée centrale, réserve sur le rebord ---------- */
  let isPortrait = false;
  function homePos(i, out) { return out.set((i - 2) * 1.75, 0.5, 0.4); }
  function railPos(slot, out) {
    const along = (slot - 2) * 1.32;
    if (isPortrait) return out.set(-(W / 2 + RAIL / 2) + 0.02, RAIL_TOP + 0.5, along);
    return out.set(along, RAIL_TOP + 0.5, -(D / 2 + RAIL / 2) + 0.02);
  }

  function startTween(d, to, toQ, opts = {}) {
    const fromP = d.drive === 'play' || d.drive === 'tween' ? d.mesh.position.clone() : new V3(d.body.position.x, d.body.position.y, d.body.position.z);
    const fromQ = d.drive === 'play' || d.drive === 'tween' ? d.mesh.quaternion.clone().multiply(ROTS[d.r].clone().invert()) : new THREE.Quaternion().copy(d.body.quaternion);
    removeFromWorld(d);
    d.tween = { fromP, fromQ, to: to.clone(), toQ: toQ.clone(), t: 0, dur: opts.dur || 0.55, arc: opts.arc ?? 2.2, then: opts.then };
    d.drive = 'tween';
  }
  function placeOnFelt(d, p, q) {
    d.body.position.set(p.x, p.y, p.z);
    d.body.quaternion.set(q.x, q.y, q.z, q.w);
    d.body.velocity.set(0, 0, 0); d.body.angularVelocity.set(0, 0, 0);
    d.body.collisionResponse = true;
    d.body.allowSleep = true;
    addToWorld(d);
    d.body.sleep();
    d.drive = 'body';
    d.where = 'felt';
  }
  function placeOnRail(d, slot, q) {
    railPos(slot, tmpV);
    d.body.position.set(tmpV.x, tmpV.y, tmpV.z);
    d.body.quaternion.set(q.x, q.y, q.z, q.w);
    removeFromWorld(d);
    d.drive = 'body';
    d.where = 'rail';
    d.slot = slot;
  }
  function sendToRail(d, slot, animate = true) {
    if (d.where === 'rail' && d.slot === slot) return;
    const q = flatten(d, new THREE.Quaternion());
    d.where = 'rail'; d.slot = slot;
    if (!animate || reduced) { placeOnRail(d, slot, q); return; }
    startTween(d, railPos(slot, new V3()), q, { then: () => placeOnRail(d, slot, q) });
  }
  function sendHome(d, animate = true, value = null) {
    const q = value ? orientFor(d, value, 0, new THREE.Quaternion()) : flatten(d, new THREE.Quaternion());
    const p = homePos(d.id, new V3());
    d.where = 'felt'; d.slot = -1;
    if (!animate || reduced) { placeOnFelt(d, p, q); return; }
    startTween(d, p, q, { dur: 0.7, arc: 2.6, then: () => placeOnFelt(d, p, q) });
  }

  /* ---------- entrée souris ---------- */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(new V3(0, 1, 0), 0);
  function setNdc(e) {
    const r = canvas.getBoundingClientRect();
    ndc.set((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
  }
  function pointerToGoal(e) {
    setNdc(e);
    plane.constant = -(cup.hold + cup.H / 2);
    const h = new V3();
    if (ray.ray.intersectPlane(plane, h)) mouseGoal.copy(h);
  }
  function pickDie(e) {
    if (!mode.canPick || phase !== 'rest') return null;
    setNdc(e);
    const meshes = dice.filter((d) => mode.pickable && mode.pickable.includes(d.id) && d.where === 'felt').map((d) => d.mesh);
    const hitObj = ray.intersectObjects(meshes, false)[0];
    if (hitObj) return hitObj.object.userData.die;
    // tolérance au doigt : dé le plus proche du point visé sur le tapis
    plane.constant = -0.5;
    const h = new V3();
    if (!ray.ray.intersectPlane(plane, h)) return null;
    let best = null, bd = 0.95;
    for (const d of dice) {
      if (!mode.pickable || !mode.pickable.includes(d.id) || d.where !== 'felt') continue;
      const dist = Math.hypot(d.body.position.x - h.x, d.body.position.z - h.z);
      if (dist < bd) { bd = dist; best = d.id; }
    }
    return best;
  }
  addEventListener('pointermove', (e) => {
    if (auto) return;
    if ((local && (phase === 'gather' || phase === 'hold')) || (phase === 'rest' && mode.canRoll)) pointerToGoal(e);
    if (phase === 'rest' && e.target === canvas) canvas.classList.toggle('pick', pickDie(e) !== null);
  });
  canvas.addEventListener('pointerdown', (e) => {
    initAudio();
    if (auto) return;
    const id = pickDie(e);
    if (id !== null) { call('onPickDie', id); return; }
    if (phase !== 'rest' || !mode.canRoll || tilt.t >= 0) return;
    pointerToGoal(e);
    const plan = call('requestGrab');
    if (!plan) return;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* rien */ }
    pointerHeld = true; pressT = performance.now();
    beginLocal(plan);
  });
  function onPointerUp() {
    const was = pointerHeld;
    pointerHeld = false;
    canvas.classList.remove('grab');
    if (!auto && was && local) release(true);
  }
  addEventListener('pointerup', onPointerUp);
  addEventListener('pointercancel', onPointerUp);

  /* ---------- ramasser et secouer ---------- */
  function beginLocal(plan) {
    local = true;
    values = null; throwWhenValues = false;
    for (const k of plan.keep || []) {
      const d = dice[k.id];
      d.saved = { p: new V3().copy(d.body.position), q: new THREE.Quaternion().copy(d.body.quaternion), where: d.where };
      sendToRail(d, k.slot);
    }
    startGather(plan.ids);
  }

  function startGather(ids) {
    active = ids.map((i) => dice[i]);
    buildCup(active.length);
    phase = 'gather'; gatherT = 0; releasePending = false;
    cup.lid.collisionResponse = true;
    cup.body.collisionResponse = true;
    canvas.classList.toggle('grab', local);
    labelInfo.clear();
    active.forEach((d) => {
      if (d.drive === 'tween') {
        d.body.position.set(d.mesh.position.x, d.mesh.position.y, d.mesh.position.z);
        const bq = d.mesh.quaternion.clone().multiply(ROTS[d.r].clone().invert());
        d.body.quaternion.set(bq.x, bq.y, bq.z, bq.w);
        d.tween = null;
      }
      d.saved = d.saved || { p: new V3().copy(d.body.position), q: new THREE.Quaternion().copy(d.body.quaternion), where: d.where };
      addToWorld(d);
      d.where = 'cup'; d.slot = -1; d.drive = 'body';
      d.from.copy(d.body.position);
      d.fromQ.copy(d.body.quaternion);
      d.toQ.setFromEuler(new THREE.Euler(Math.floor(rand(0, 4)) * Math.PI / 2, rand(0, 6.3), Math.floor(rand(0, 4)) * Math.PI / 2, 'YXZ'));
      d.body.collisionResponse = false;
      d.body.allowSleep = false;
      d.body.linearDamping = 0.06; d.body.angularDamping = 0.08;
      d.body.wakeUp();
    });
    mix = 0; mixFull = false;
    call('onShake', { phase, mix: 0, local });
  }
  function slotWorld(i, out) { return out.copy(cup.slots[i]).applyQuaternion(cup.Q).add(cup.base); }
  function updateGather() {
    const dur = 0.34, stag = 0.028;
    let done = true;
    active.forEach((d, i) => {
      const t = clamp((gatherT - i * stag) / dur, 0, 1);
      if (t < 1) done = false;
      const e = easeInOut(t);
      slotWorld(i, tmpV);
      const p = d.from.clone().lerp(tmpV, e); p.y += Math.sin(Math.PI * e) * 3;
      tmpQ.copy(cup.Q).multiply(d.toQ);
      const q = d.fromQ.clone().slerp(tmpQ, e);
      d.body.position.set(p.x, p.y, p.z); d.body.quaternion.set(q.x, q.y, q.z, q.w);
      d.body.velocity.set(0, 0, 0); d.body.angularVelocity.set(0, 0, 0);
    });
    if (done || releasePending) finishGather();
  }
  function finishGather() {
    active.forEach((d, i) => {
      slotWorld(i, tmpV);
      tmpQ.copy(cup.Q).multiply(d.toQ);
      d.body.position.set(tmpV.x, tmpV.y, tmpV.z); d.body.quaternion.set(tmpQ.x, tmpQ.y, tmpQ.z, tmpQ.w);
      d.body.velocity.copy(cup.body.velocity); d.body.angularVelocity.set(0, 0, 0);
      d.body.collisionResponse = true; d.body.wakeUp();
    });
    phase = 'hold';
    if (releasePending) { releasePending = false; tryThrow(); }
  }

  function release(user) {
    // un clic rapide : le gobelet se secoue tout seul puis lance
    if (user && (phase === 'gather' || phase === 'hold') && performance.now() - pressT < 230) { beginAuto(mouseGoal.clone()); return; }
    if (phase === 'gather') { releasePending = true; return; }
    if (phase === 'hold') tryThrow();
  }
  function tryThrow() {
    if (!local) return;
    if (!values) { throwWhenValues = true; return; } // les valeurs du serveur ne sont pas encore arrivées
    throwWhenValues = false;
    const rec = throwAndSimulate(values);
    call('onThrow', rec);
  }

  function camFwd() { const f = new V3(); camera.getWorldDirection(f); f.y = 0; return f.normalize(); }
  function aimFrom(p) {
    const v = new V3(camTarget.x - p.x, 0, camTarget.z - p.z);
    return v.lengthSq() < 2 ? camFwd() : v.normalize();
  }
  function beginAuto(start) {
    start.y = cup.hold + cup.H / 2;
    const dir = aimFrom(start), side = new V3(-dir.z, 0, dir.x);
    dir.addScaledVector(side, rand(-0.25, 0.25)).normalize();
    auto = { t: 0, start, side, dir, ph: rand(0, Math.PI * 2) };
  }

  /* ---------- lancer : simulation, réorientation, enregistrement ---------- */
  function launch() {
    const now = performance.now();
    let old = trail[0];
    for (const s of trail) if (now - s.t <= 90) { old = s; break; }
    const vel = old ? cup.P.clone().sub(old.p).divideScalar(Math.max(0.016, (now - old.t) / 1000)) : new V3();
    vel.y = 0;
    const speed = local ? vel.length() : 0;
    const dir = auto ? auto.dir.clone() : aimFrom(cup.P);
    if (!auto && speed > 2) dir.addScaledVector(vel.clone().normalize(), clamp(speed / 10, 0, 0.9)).normalize();
    tilt.t = 0; tilt.dir.copy(dir);
    cup.lid.collisionResponse = false;
    const push = 7.8 + Math.min(speed, 26) * 0.43;
    const cvel = cup.body.velocity.clone().scale(auto ? 0.4 : 1);
    const pull = new V3(camTarget.x - cup.P.x, 0, camTarget.z - cup.P.z).multiplyScalar(0.55);
    active.forEach((d) => {
      d.body.allowSleep = true;
      d.body.linearDamping = 0.14; d.body.angularDamping = 0.28;
      const a = rand(-0.32, 0.32), ca = Math.cos(a), sa = Math.sin(a), k = push * rand(0.82, 1.15);
      const fx = dir.x * ca - dir.z * sa, fz = dir.x * sa + dir.z * ca;
      d.body.velocity.set(cvel.x * 0.25 + fx * k + pull.x, 5.5 + rand(0, 3.5) + Math.min(speed, 26) * 0.085, cvel.z * 0.25 + fz * k + pull.z);
      d.body.angularVelocity.set(rand(-24, 24), rand(-24, 24), rand(-24, 24));
      d.body.wakeUp();
    });
    return speed;
  }

  function keepInsideRoll(rollT, inv) {
    active.forEach((d) => {
      const b = d.body;
      if (b.position.y < -1.5 || Math.abs(b.position.x) > W / 2 + 0.5 || Math.abs(b.position.z) > D / 2 + 0.5) {
        b.position.set(rand(-3, 3), 4, rand(-2, 2)); b.velocity.set(0, 0, 0); b.wakeUp();
      }
    });
    if (tilt.t < 0 && rollT > 1.3) {
      inv.copy(cup.Q).invert();
      active.forEach((d) => {
        const b = d.body;
        tmpV.set(b.position.x, b.position.y, b.position.z).sub(cup.base).applyQuaternion(inv);
        if (tmpV.y > -0.2 && tmpV.y < cup.H + 0.2 && Math.hypot(tmpV.x, tmpV.z) < cup.R + 0.1) {
          b.position.set(cup.P.x + tilt.dir.x * (cup.R + 1.5), 1.5, cup.P.z + tilt.dir.z * (cup.R + 1.5));
          b.velocity.set(tilt.dir.x * 4, 2, tilt.dir.z * 4); b.wakeUp();
        }
      });
    }
  }

  /** Simule le lancer jusqu'à l'arrêt (synchrone), réoriente les dés et renvoie l'enregistrement. */
  function throwAndSimulate(vals) {
    const speed = launch();
    phase = 'play';
    whoosh(clamp(0.45 + speed / 22, 0.45, 1.2));
    const ids = active.map((d) => d.id);
    const frames = [];
    const snap = () => {
      const f = new Float32Array(active.length * 7 + 7);
      active.forEach((d, k) => {
        const p = d.body.position, q = d.body.quaternion, o = k * 7;
        f[o] = p.x; f[o + 1] = p.y; f[o + 2] = p.z; f[o + 3] = q.x; f[o + 4] = q.y; f[o + 5] = q.z; f[o + 6] = q.w;
      });
      const o = active.length * 7, cp = cup.body.position, cq = cup.body.quaternion;
      f[o] = cp.x; f[o + 1] = cp.y; f[o + 2] = cp.z; f[o + 3] = cq.x; f[o + 4] = cq.y; f[o + 5] = cq.z; f[o + 6] = cq.w;
      frames.push(f);
    };
    simRec = { snd: [], frame: 0 };
    snap();
    const inv = new THREE.Quaternion();
    let rollT = 0, settleT = 0;
    for (let step = 1; step <= MAX_STEPS; step++) {
      syncCupBody(H_STEP);
      world.step(H_STEP);
      for (const d of active) {
        const v = d.body.velocity, w = d.body.angularVelocity, lv = v.length(), lw = w.length();
        if (lv > 25) v.scale(25 / lv, v);
        if (lw > 40) w.scale(40 / lw, w);
      }
      cup.body.position.set(cup.base.x, cup.base.y, cup.base.z);
      cup.body.quaternion.set(cup.Q.x, cup.Q.y, cup.Q.z, cup.Q.w);
      keepInsideRoll(rollT, inv);
      rollT += H_STEP;
      if (step % 2 === 0) { snap(); simRec.frame = frames.length - 1; }
      const lim = rollT > 2 ? 2.5 : 1;
      const still = active.every((d) => d.body.sleepState === CANNON.Body.SLEEPING || (d.body.velocity.length() < 0.12 * lim && d.body.angularVelocity.length() < 0.25 * lim));
      settleT = still && tilt.t < 0 ? settleT + H_STEP : 0;
      if (settleT > 0.18 || rollT > 5) {
        let cocked = false;
        for (const d of active) {
          if (physicalUp(d.body.quaternion).best < 0.9) {
            cocked = true; d.body.wakeUp();
            const bp = d.body.position;
            d.body.velocity.set(-bp.x * 0.35 + rand(-1, 1), 6, -bp.z * 0.35 + rand(-1, 1));
            d.body.angularVelocity.set(rand(-8, 8), rand(-8, 8), rand(-8, 8));
          }
        }
        if (!cocked) break;
        settleT = 0; rollT = Math.min(rollT, 3.5);
      }
    }
    // dernier recours : un dé resté de chant est posé à plat
    for (const d of active) {
      if (physicalUp(d.body.quaternion).best < 0.9) {
        const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().copy(d.body.quaternion));
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.round(e.x / (Math.PI / 2)) * Math.PI / 2, e.y, Math.round(e.z / (Math.PI / 2)) * Math.PI / 2));
        d.body.quaternion.set(q.x, q.y, q.z, q.w); d.body.position.y = 0.5;
      }
      d.body.velocity.set(0, 0, 0); d.body.angularVelocity.set(0, 0, 0); d.body.sleep();
    }
    snap();
    const snd = simRec.snd;
    simRec = null;
    tilt.t = -1;
    active.forEach((d, k) => remap(d, vals[k]));
    const rec = encode(ids, frames, snd);
    startPlayback(decode(rec), true);
    return rec;
  }

  function encode(ids, frames, snd) {
    const n = ids.length, d = [], c = [];
    for (const f of frames) {
      for (let k = 0; k < n; k++) {
        const o = k * 7;
        d.push(Math.round(f[o] * 1000), Math.round(f[o + 1] * 1000), Math.round(f[o + 2] * 1000),
          Math.round(f[o + 3] * 10000), Math.round(f[o + 4] * 10000), Math.round(f[o + 5] * 10000), Math.round(f[o + 6] * 10000));
      }
      const o = n * 7;
      c.push(Math.round(f[o] * 1000), Math.round(f[o + 1] * 1000), Math.round(f[o + 2] * 1000),
        Math.round(f[o + 3] * 10000), Math.round(f[o + 4] * 10000), Math.round(f[o + 5] * 10000), Math.round(f[o + 6] * 10000));
    }
    return { fps: REC_FPS, frames: frames.length, ids, d, c, s: snd, r: ids.map((id) => dice[id].r) };
  }
  function decode(rec) {
    const n = rec.ids.length;
    const toF = (arr, i) => (i % 7 < 3 ? arr[i] / 1000 : arr[i] / 10000);
    const d = new Float32Array(rec.d.length), c = new Float32Array(rec.c.length);
    for (let i = 0; i < d.length; i++) d[i] = toF(rec.d, i);
    for (let i = 0; i < c.length; i++) c[i] = toF(rec.c, i);
    return { fps: rec.fps, frames: rec.frames, ids: rec.ids, n, d, c, s: rec.s, r: rec.r };
  }

  /* ---------- relecture ---------- */
  function startPlayback(rec, isLocal) {
    phase = 'play';
    labelInfo.clear();
    active = rec.ids.map((i) => dice[i]);
    active.forEach((d, k) => {
      d.r = rec.r[k];
      d.drive = 'play';
      d.where = 'felt';
      d.tween = null;
    });
    {
      // les corps sont placés directement à l'arrivée (valeurs arrondies de l'enregistrement,
      // identiques chez tous) ; seuls les maillages rejouent le trajet
      const last = (rec.frames - 1) * rec.n * 7;
      active.forEach((d, k) => {
        const o = last + k * 7;
        addToWorld(d);
        d.body.collisionResponse = true;
        d.body.position.set(rec.d[o], rec.d[o + 1], rec.d[o + 2]);
        d.body.quaternion.set(rec.d[o + 3], rec.d[o + 4], rec.d[o + 5], rec.d[o + 6]).normalize();
        d.body.velocity.set(0, 0, 0); d.body.angularVelocity.set(0, 0, 0);
        d.body.allowSleep = true; d.body.sleep();
      });
    }
    if (!isLocal) whoosh(0.8);
    // le gobelet devient fantôme : en revenant au bord, il ne doit plus bousculer les dés posés
    cup.body.collisionResponse = false;
    cup.lid.collisionResponse = false;
    play = { rec, t: 0, lastFrame: -1 };
    tilt.t = -1;
    auto = null;
    call('onShake', { phase: 'play', mix: 1, local });
  }

  const pA = new V3(), pB = new V3(), qA = new THREE.Quaternion(), qB = new THREE.Quaternion();
  function updatePlayback(dt) {
    const { rec } = play;
    play.t += dt;
    const fpos = Math.min(play.t * rec.fps, rec.frames - 1);
    const f0 = Math.floor(fpos), f1 = Math.min(f0 + 1, rec.frames - 1), a = fpos - f0;
    const read = (arr, base, p, q) => { p.set(arr[base], arr[base + 1], arr[base + 2]); q.set(arr[base + 3], arr[base + 4], arr[base + 5], arr[base + 6]).normalize(); };
    active.forEach((d, k) => {
      read(rec.d, (f0 * rec.n + k) * 7, pA, qA);
      read(rec.d, (f1 * rec.n + k) * 7, pB, qB);
      d.mesh.position.copy(pA).lerp(pB, a);
      d.mesh.quaternion.copy(qA).slerp(qB, a).multiply(ROTS[d.r]);
    });
    read(rec.c, f0 * 7, pA, qA);
    read(rec.c, f1 * 7, pB, qB);
    cup.group.position.copy(pA).lerp(pB, a);
    cup.group.quaternion.copy(qA).slerp(qB, a);
    if (f0 > play.lastFrame) {
      for (const e of rec.s) if (e[0] > play.lastFrame && e[0] <= f0) impact(KIND[e[1]] || 'felt', e[2] / 10, e[3] / 10, e[4] / 10);
      play.lastFrame = f0;
    }
    if (fpos >= rec.frames - 1) endPlayback();
  }
  function endPlayback() {
    const { rec } = play;
    const lc = (rec.frames - 1) * 7;
    cup.P.set(rec.c[lc], cup.hold + cup.H / 2, rec.c[lc + 2]);
    cup.Q.identity();
    play = null;
    active.forEach((d) => { d.drive = 'body'; d.where = 'felt'; d.saved = null; });
    dice.forEach((d) => { d.saved = null; });
    phase = 'rest';
    local = false;
    values = null;
    canvas.classList.remove('grab');
    call('onSettled', active.map((d) => ({ id: d.id, value: shownValue(d) })));
    call('onShake', { phase: 'rest', mix: 0, local: false });
  }

  /* ---------- pilotage cinématique du gobelet ---------- */
  const leanQ = new THREE.Quaternion(), tiltQ = new THREE.Quaternion();
  const smVel = new V3(), homeDir = new V3(0, 0, 1), lastVel = new V3(), accV = new V3();
  function syncCupBody(h) {
    const lim = cup.R + 0.55;
    let gx = clamp(mouseGoal.x, -W / 2 + lim, W / 2 - lim), gz = clamp(mouseGoal.z, -D / 2 + lim, D / 2 - lim);
    // au repos, le gobelet attend au bord du tapis côté joueur pour ne pas cacher les dés
    if (phase !== 'gather' && phase !== 'hold' && (tilt.t < 0 || tilt.t > 0.24)) {
      const out = isPortrait ? -0.4 : cup.R * 0.8 + 0.9;
      if (!mode.canRoll && phase === 'rest') { gx = 0; gz = 0; }
      if (Math.abs(homeDir.z) >= Math.abs(homeDir.x)) gz = Math.sign(homeDir.z) * (D / 2 + out);
      else gx = Math.sign(homeDir.x) * (W / 2 + out);
    }
    if (h > 0) {
      tmpV.set(gx - cup.P.x, 0, gz - cup.P.z).multiplyScalar(1 - Math.exp(-h * 17));
      const maxStep = 26 * h;
      if (tmpV.length() > maxStep) tmpV.setLength(maxStep);
      cup.P.add(tmpV);
      tmpV.divideScalar(h);
      accV.lerp(tmpV.clone().sub(lastVel).divideScalar(h), 1 - Math.exp(-h * 25)); lastVel.copy(tmpV);
      smVel.lerp(tmpV, 1 - Math.exp(-h * 12));
      const held = phase === 'hold' || phase === 'gather';
      shake = clamp(shake + (held ? accV.length() / 150 : 0) * h, 0, 1) * Math.exp(-h * 2.4);
      if (phase === 'hold') mix = Math.min(1, mix + shake * h * (auto ? 2.5 : 1.3));
      shakePh += h * (22 + shake * 10);
      cup.P.y = cup.hold + cup.H / 2 + (phase === 'hold' ? Math.sin(shakePh) * 0.32 * shake : 0);
    } else { cup.P.x = gx; cup.P.z = gz; }
    let ang = 0;
    if (tilt.t >= 0) {
      tilt.t += h;
      const t = tilt.t;
      const sn = (u) => (1 - Math.cos(Math.PI * clamp(u, 0, 1))) / 2;
      ang = t < 0.2 ? sn(t / 0.2) : t < 0.34 ? 1 : 1 - sn((t - 0.34) / 0.42);
      if (t >= 0.06 && cup.body.collisionResponse) cup.body.collisionResponse = false;
      if (t >= 0.76) tilt.t = -1;
      ang *= 2.15;
    }
    const axis = new V3().crossVectors(UP, tilt.dir).normalize();
    tiltQ.setFromAxisAngle(axis, ang);
    const lv = smVel.clone().multiplyScalar(0.02); if (lv.length() > 0.4) lv.setLength(0.4);
    leanQ.setFromEuler(new THREE.Euler(lv.z, 0, -lv.x));
    cup.Q.copy(tiltQ).multiply(leanQ);
    cup.base.set(0, -cup.H / 2, 0).applyQuaternion(cup.Q).add(cup.P);
    if (h > 0) {
      const b = cup.body;
      b.velocity.set((cup.base.x - b.position.x) / h, (cup.base.y - b.position.y) / h, (cup.base.z - b.position.z) / h);
      const cq = new THREE.Quaternion(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
      const dq = cup.Q.clone().multiply(cq.invert());
      if (dq.w < 0) { dq.x *= -1; dq.y *= -1; dq.z *= -1; dq.w *= -1; }
      const a = 2 * Math.acos(clamp(dq.w, -1, 1)), s = Math.sqrt(1 - dq.w * dq.w);
      if (s > 1e-5) b.angularVelocity.set(dq.x / s * a / h, dq.y / s * a / h, dq.z / s * a / h);
      else b.angularVelocity.set(0, 0, 0);
    }
  }

  /* ---------- boucle physique en direct (repos, ramassage, secousse) ---------- */
  let acc = 0;
  const inv = new THREE.Quaternion();
  function physics(dt) {
    if (phase === 'play') return;
    acc += Math.min(dt, 0.1);
    let n = 0;
    while (acc >= H_STEP && n < 10) {
      if (auto && (phase === 'gather' || phase === 'hold')) {
        auto.t += H_STEP;
        const t = auto.t;
        mouseGoal.copy(auto.start)
          .addScaledVector(auto.side, (Math.sin(t * 26 + auto.ph) - Math.sin(auto.ph)) * 1.6)
          .addScaledVector(auto.dir, Math.sin(t * 19) * 0.9 + t * 2.2);
        if (t > 1.0) { if (phase === 'gather') releasePending = true; else release(false); }
        if (phase === 'play') break;
      }
      syncCupBody(H_STEP);
      if (phase === 'gather') gatherT += H_STEP;
      if (phase === 'hold' && shake > 0.06) {
        for (const d of active) if (Math.random() < H_STEP * 8 * shake) {
          const b = d.body, k = shake, kh = k * (1 + CUP_EXTRA.r * 0.7), kv = k * (1 + CUP_EXTRA.h * 0.3);
          b.velocity.x += rand(-2.6, 2.6) * kh; b.velocity.z += rand(-2.6, 2.6) * kh; b.velocity.y += rand(2.5, 7.2) * kv;
          b.angularVelocity.x += rand(-15, 15) * k; b.angularVelocity.y += rand(-10, 10) * k; b.angularVelocity.z += rand(-15, 15) * k;
        }
      }
      world.step(H_STEP);
      cup.body.position.set(cup.base.x, cup.base.y, cup.base.z);
      cup.body.quaternion.set(cup.Q.x, cup.Q.y, cup.Q.z, cup.Q.w);
      if (phase === 'gather') updateGather();
      if (phase === 'play') break;
      acc -= H_STEP; n++;
    }
    if (n === 10) acc = 0;
    if (phase !== 'gather' && phase !== 'hold') auto = null;
    if (phase === 'hold') {
      // un dé sorti du gobelet pendant la secousse y est remis
      inv.copy(cup.Q).invert();
      active.forEach((d, i) => {
        const b = d.body;
        tmpV.set(b.position.x, b.position.y, b.position.z).sub(cup.base).applyQuaternion(inv);
        if (tmpV.y < -0.3 || tmpV.y > cup.H + 0.3 || Math.hypot(tmpV.x, tmpV.z) > cup.R + 0.1) {
          slotWorld(i, tmpV); b.position.set(tmpV.x, tmpV.y, tmpV.z); b.velocity.copy(cup.body.velocity);
        }
      });
    }
  }

  /* ---------- étiquettes et anneaux de sélection ---------- */
  const lp = new V3();
  function placeLabels() {
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    dice.forEach((d) => {
      const info = phase === 'rest' && d.drive === 'body' ? labelInfo.get(d.id) : null;
      if (!info) { if (d.label.classList.contains('on')) d.label.classList.remove('on'); return; }
      if (d.label.dataset.text !== info.text || d.label.dataset.cls !== info.cls) {
        d.label.textContent = info.text;
        d.label.className = `lbl ${info.cls}`;
        d.label.dataset.text = info.text; d.label.dataset.cls = info.cls;
        void d.label.offsetWidth;
      }
      d.label.classList.add('on');
      lp.copy(d.mesh.position); lp.y += 0.95; lp.project(camera);
      d.label.style.transform = `translate(${(lp.x * 0.5 + 0.5) * cw}px,${(-lp.y * 0.5 + 0.5) * ch}px) translate(-50%,-100%)`;
    });
  }
  function updateRings(dt, t) {
    for (const d of dice) {
      const info = labelInfo.get(d.id);
      const want = phase === 'rest' && d.where === 'felt' && d.drive === 'body' && info && info.cls.includes('sel') ? 1 : 0;
      d.ringOn += (want - d.ringOn) * (1 - Math.exp(-dt * 12));
      d.ring.visible = d.ringOn > 0.02;
      if (d.ring.visible) {
        d.ring.position.x = d.mesh.position.x; d.ring.position.z = d.mesh.position.z;
        d.ring.material.opacity = d.ringOn * (0.75 + Math.sin(t * 4) * 0.15);
        const s = 0.85 + d.ringOn * 0.15; d.ring.scale.set(s, s, s);
      }
    }
  }

  /* ---------- mise en page caméra ---------- */
  function layout() {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    const portrait = w / h < 0.95;
    const changed = portrait !== isPortrait;
    isPortrait = portrait;
    camera.fov = portrait ? 50 : 36;
    const dir = portrait ? new V3(13, 19, 0.001).normalize() : new V3(0, 19, 13).normalize();
    const halfW = (portrait ? D : W) / 2 + RAIL + 0.8;
    const hf = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);
    const dist = Math.max(portrait ? 24 : 25, halfW / Math.tan(hf) + 6);
    camera.position.copy(camTarget).addScaledVector(dir, dist);
    camBase.copy(camera.position);
    camera.lookAt(camTarget);
    camera.updateProjectionMatrix();
    homeDir.set(dir.x, 0, dir.z);
    if (changed) dice.forEach((d) => { if (d.where === 'rail' && d.drive === 'body') placeOnRail(d, d.slot, new THREE.Quaternion().copy(d.body.quaternion)); });
  }
  addEventListener('resize', layout);
  new ResizeObserver(layout).observe(canvas);

  /* ---------- boucle ---------- */
  const clock = new THREE.Clock();
  function frame() {
    const dt = Math.min(clock.getDelta(), 0.1), t = clock.elapsedTime;
    physics(dt);
    if (play) updatePlayback(dt);
    // tweens (rebord, rangée centrale)
    for (const d of dice) {
      if (d.drive !== 'tween' || !d.tween) continue;
      const tw = d.tween;
      tw.t += dt / tw.dur;
      const e = easeInOut(clamp(tw.t, 0, 1));
      d.mesh.position.copy(tw.fromP).lerp(tw.to, e); d.mesh.position.y += Math.sin(Math.PI * e) * tw.arc;
      d.mesh.quaternion.copy(tw.fromQ).slerp(tw.toQ, e).multiply(ROTS[d.r]);
      if (tw.t >= 1) { d.tween = null; if (tw.then) tw.then(); else d.drive = 'body'; }
    }
    if (phase === 'gather' || phase === 'hold') {
      if (local) {
        const now = performance.now();
        if (now - lastCupSent > 50) { lastCupSent = now; call('onCup', mouseGoal.x, mouseGoal.z); }
      }
      if (mix >= 1 && !mixFull) mixFull = true;
      call('onShake', { phase, mix, local });
    }
    trail.push({ t: performance.now(), p: cup.P.clone() });
    while (trail.length > 30) trail.shift();
    for (const d of dice) {
      if (d.drive === 'body') {
        d.mesh.position.set(d.body.position.x, d.body.position.y, d.body.position.z);
        visualQ(d, d.body.quaternion, d.mesh.quaternion);
      }
    }
    if (!play) { cup.group.position.copy(cup.body.position); cup.group.quaternion.copy(cup.body.quaternion); }
    {
      let near = false;
      if (phase === 'play' || phase === 'rest') {
        const reach = cup.R + 1.6;
        const cx = cup.group.position.x, cz = cup.group.position.z;
        for (const d of dice) if (d.where !== 'rail' && Math.hypot(d.mesh.position.x - cx, d.mesh.position.z - cz) < reach) { near = true; break; }
        if (play && play.t < 0.8) near = true;
      }
      const target = near ? 0.32 : 1;
      cup.fade += (target - cup.fade) * (1 - Math.exp(-dt * 10));
      const tr = cup.fade < 0.985;
      for (const m of cup.mats) {
        if (m.transparent !== tr) { m.transparent = tr; m.depthWrite = !tr; m.needsUpdate = true; }
        m.opacity = cup.fade;
      }
      cup.shell.castShadow = cup.fade > 0.7;
    }
    const fl = 0.85 + Math.sin(t * 11) * 0.06 + Math.sin(t * 23.7) * 0.05 + Math.random() * 0.05;
    candleLight.intensity = 22 * fl; flame.scale.set(0.5 + fl * 0.08, 0.9 + fl * 0.2, 1);
    if (!reduced) {
      const p = dustGeo.attributes.position.array;
      for (let i = 0; i < DUST; i++) {
        const s = dustSeed[i];
        p[i * 3] += Math.sin(t * 0.3 + s) * 0.004; p[i * 3 + 1] += 0.003 + Math.sin(t * 0.5 + s * 2) * 0.002; p[i * 3 + 2] += Math.cos(t * 0.27 + s) * 0.004;
        if (p[i * 3 + 1] > 15) p[i * 3 + 1] = 1;
      }
      dustGeo.attributes.position.needsUpdate = true;
    }
    for (const p of puffs) if (p.life > 0) {
      p.life -= dt * 2.2;
      if (p.life <= 0) { p.sp.visible = false; continue; }
      p.sp.position.x += p.vx * dt; p.sp.position.z += p.vz * dt; p.sp.position.y += dt * 0.5;
      const sc = p.s * (1.7 - p.life * 0.7); p.sp.scale.set(sc, sc, 1);
      p.sp.material.opacity = p.life * 0.32;
    }
    camera.position.copy(camBase);
    if (trauma > 0.001 && !reduced) {
      const a = trauma * trauma * 0.22;
      camera.position.x += Math.sin(t * 71) * a; camera.position.y += Math.sin(t * 89 + 1) * a * 0.6; camera.position.z += Math.sin(t * 61 + 2) * a;
    }
    trauma = Math.max(0, trauma - dt * 2.8);
    updateRings(dt, t);
    placeLabels();
    composer.render();
    requestAnimationFrame(frame);
  }

  /* ---------- mise en place ---------- */
  layout();
  buildCup(NDICE);
  dice.forEach((d) => placeOnFelt(d, homePos(d.id, new V3()), orientFor(d, [1, 5, 3, 6, 2][d.id], 0, new THREE.Quaternion())));
  requestAnimationFrame(frame);

  /* ---------- API ---------- */
  let lastTurnKey = null;

  return {
    get phase() { return phase; },
    get local() { return local; },
    initAudio,
    setMuted,
    sfx: { chime, thud, whoosh },

    /** Ce que le joueur local peut faire sur la table. */
    setMode(m) {
      mode = { canRoll: !!m.canRoll, canPick: !!m.canPick, pickable: m.pickable || [] };
      if (!mode.canPick) canvas.classList.remove('pick');
    },

    setTheme(key) {
      if (!THEMES[key] || key === theme) return;
      theme = key;
      dice.forEach((d) => { d.mesh.material = matsFor(key); });
    },

    /** Étiquettes au-dessus des dés : Map id -> { text, cls } (cls : sel | can | dead). */
    setLabels(map) {
      labelInfo.clear();
      for (const [id, info] of map) labelInfo.set(id, info);
    },

    /**
     * Aligne la table sur l'état du serveur quand rien ne bouge :
     * nouveau tour (dés au centre), dés gardés sur le rebord, valeurs et poses.
     */
    sync(view, { first = false } = {}) {
      if (phase !== 'rest') return false;
      const turn = view.turn;
      const turnKey = turn ? `${turn.n}` : 'none';
      const newTurn = turnKey !== lastTurnKey;
      lastTurnKey = turnKey;
      const animate = !first;
      dice.forEach((d, i) => {
        const sv = view.dice[i];
        if (sv && sv.r !== undefined && first) d.r = sv.r;
        const keptSlot = turn ? turn.kept[i] : -1;
        if (keptSlot >= 0) { sendToRail(d, keptSlot, animate); return; }
        if (newTurn || first) {
          if (first && sv && sv.pose) {
            const [x, y, z] = sv.pose.p.map((n) => n / 1000);
            const [qx, qy, qz, qw] = sv.pose.q.map((n) => n / 10000);
            placeOnFelt(d, new V3(x, y, z), new THREE.Quaternion(qx, qy, qz, qw).normalize());
          } else if (first || d.where === 'rail' || newTurn) {
            sendHome(d, animate, sv && sv.v);
          }
          return;
        }
        if (d.where === 'rail') { sendHome(d, animate, sv && sv.v); return; }
        // valeur affichée différente de celle du serveur (lancer manqué, arrivée en cours) : on corrige
        if (sv && sv.v && d.drive === 'body' && d.where === 'felt' && shownValue(d) !== sv.v) {
          const q = orientFor(d, sv.v, 0, new THREE.Quaternion());
          placeOnFelt(d, new V3(d.body.position.x, 0.5, d.body.position.z), q);
        }
      });
      return true;
    },

    /** Un autre joueur prend le gobelet : ses dés y sont ramassés, puis suivent sa main. */
    remoteGrab(ids, cupX, cupZ) {
      if (phase !== 'rest') return false;
      local = false;
      values = null;
      if (Number.isFinite(cupX)) mouseGoal.set(cupX, 0, cupZ);
      else mouseGoal.set(0, 0, D / 2 - 3.5);
      startGather(ids);
      return true;
    },
    remoteCup(x, z) {
      if (local || (phase !== 'gather' && phase !== 'hold')) return;
      mouseGoal.set(x, 0, z);
    },

    /** Valeurs tirées par le serveur pour mon lancer. */
    setValues(ids, vals) {
      if (!local) return;
      if (ids.length !== active.length || ids.some((id, k) => id !== active[k].id)) return;
      values = vals;
      if (throwWhenValues && phase === 'hold') tryThrow();
    },

    /** Le serveur a refusé ma prise : les dés retournent où ils étaient. */
    abortGather() {
      if (!local || (phase !== 'gather' && phase !== 'hold')) return;
      auto = null; pointerHeld = false;
      phase = 'rest'; local = false; values = null; throwWhenValues = false;
      canvas.classList.remove('grab');
      dice.forEach((d) => {
        if (!d.saved) return;
        const s = d.saved; d.saved = null;
        if (s.where === 'rail') { sendToRail(d, d.slot >= 0 ? d.slot : 0); return; }
        d.body.collisionResponse = true;
        startTween(d, s.p, s.q, { dur: 0.4, arc: 1.2, then: () => placeOnFelt(d, s.p, s.q) });
      });
      active = [];
      cup.body.collisionResponse = false;
      cup.lid.collisionResponse = false;
      call('onShake', { phase: 'rest', mix: 0, local: false });
    },

    /** Lancer reçu du réseau : relecture (rec) ou simulation locale (rec absent : lancer automatique du serveur). */
    playThrow({ ids, values: vals, rec }) {
      if (rec) {
        if (local) return; // mon propre lancer est déjà en cours de relecture
        if (phase === 'play') return;
        if (phase !== 'gather' && phase !== 'hold') {
          active = ids.map((i) => dice[i]);
          active.forEach((d) => { d.tween = null; d.where = 'felt'; });
          buildCup(active.length);
        }
        startPlayback(decode(rec), false);
        return;
      }
      if (phase === 'play') return;
      // lancer automatique : chacun simule de son côté, avec les mêmes valeurs
      if (phase === 'rest') { local = false; startGather(ids); }
      if (phase === 'gather') finishGather();
      local = false; auto = null;
      throwAndSimulate(vals);
    },

    /** Lancer automatique (bouton ou barre d'espace) : comme un clic rapide sur le tapis. */
    autoRoll() {
      if (phase !== 'rest' || !mode.canRoll || tilt.t >= 0) return false;
      initAudio();
      const plan = call('requestGrab');
      if (!plan) return false;
      const start = camFwd().multiplyScalar(-(Math.min(W, D) / 2 - cup.R - 1.2));
      beginAuto(start);
      mouseGoal.copy(auto.start);
      beginLocal(plan);
      return true;
    },

    debug: {
      dice, cup, world,
      get mix() { return mix; },
      shownValue: (i) => shownValue(dice[i]),
      /** Position à l'écran d'un dé (tests). */
      screenOf(i) {
        const r = canvas.getBoundingClientRect();
        const p = dice[i].mesh.position.clone().project(camera);
        return { x: r.left + (p.x * 0.5 + 0.5) * r.width, y: r.top + (-p.y * 0.5 + 0.5) * r.height };
      },
      pose: (i) => [dice[i].mesh.position.x, dice[i].mesh.position.z].map((n) => Math.round(n * 100) / 100),
      where: (i) => dice[i].where
    }
  };
}
