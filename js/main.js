/* =========================================================
   VELOCE — Aurelia V12
   Interactive showroom · three.js
   ========================================================= */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = (sel, ctx = document) => ctx.querySelector(sel);
const $$ = (sel, ctx = document) => Array.from(ctx.querySelectorAll(sel));

const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isCoarsePointer = window.matchMedia('(pointer: coarse)').matches;

const hero = $('#hero');
const canvas = $('#scene');
const loaderEl = $('#loader');
const loadBar = $('#loadBar');
const loadPct = $('#loadPct');

/* =========================================================
   Page UI (independent of WebGL)
   ========================================================= */
const header = $('#siteHeader');
const progressBar = $('#scrollProgress');

let scrollTicking = false;
function onScroll() {
  if (scrollTicking) return;
  scrollTicking = true;
  requestAnimationFrame(() => {
    const y = window.scrollY;
    header.classList.toggle('scrolled', y > 24);

    const max = document.documentElement.scrollHeight - window.innerHeight;
    const p = max > 0 ? Math.min(1, Math.max(0, y / max)) : 0;
    progressBar.style.transform = `scaleX(${p})`;
    scrollTicking = false;
  });
}
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();

/* Mobile menu */
const menuBtn = $('#menuBtn');
const mobileNav = $('#mobileNav');

function setMenu(open) {
  document.body.classList.toggle('menu-open', open);
  menuBtn.setAttribute('aria-expanded', String(open));
  menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  mobileNav.setAttribute('aria-hidden', String(!open));
}

menuBtn.addEventListener('click', () => {
  setMenu(!document.body.classList.contains('menu-open'));
});
$$('[data-nav-link]').forEach((link) => {
  link.addEventListener('click', () => setMenu(false));
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('menu-open')) setMenu(false);
});

/* Reveal on scroll */
const revealEls = $$('.reveal').filter((el) => !el.closest('.hero'));

if ('IntersectionObserver' in window) {
  const revealObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('in');
        revealObserver.unobserve(entry.target);
      });
    },
    { threshold: 0.14, rootMargin: '0px 0px -6% 0px' }
  );
  revealEls.forEach((el) => revealObserver.observe(el));
} else {
  revealEls.forEach((el) => el.classList.add('in'));
}

/* Animated numbers */
const counters = $$('.count');

function animateCount(el) {
  const target = parseFloat(el.dataset.count || '0');
  const decimals = parseInt(el.dataset.decimals || '0', 10);
  const useFormat = el.dataset.format === '1';
  const duration = 1700;
  const start = performance.now();

  function frame(now) {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    const value = target * eased;
    el.textContent = useFormat
      ? Math.round(value).toLocaleString('en-US')
      : value.toFixed(decimals);
    if (t < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

if ('IntersectionObserver' in window) {
  const countObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        animateCount(entry.target);
        countObserver.unobserve(entry.target);
      });
    },
    { threshold: 0.6 }
  );
  counters.forEach((el) => countObserver.observe(el));
} else {
  counters.forEach((el) => {
    el.textContent = Number(el.dataset.count).toLocaleString('en-US');
  });
}

/* Toast */
const toastEl = $('#toast');
let toastTimer = null;
function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('is-visible'), 4200);
}

/* Reservation form */
const reserveForm = $('#reserveForm');
reserveForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!reserveForm.checkValidity()) {
    reserveForm.reportValidity();
    return;
  }
  reserveForm.classList.add('is-sent');
  const btnLabel = reserveForm.querySelector('.btn-full span');
  btnLabel.textContent = 'Request received';

  const name = (reserveForm.elements.namedItem('name')?.value || '').trim().split(' ')[0];
  showToast(`Thank you${name ? `, ${name}` : ''} — a Veloce specialist will be in touch.`);

  reserveForm.reset();
  setTimeout(() => {
    reserveForm.classList.remove('is-sent');
    btnLabel.textContent = 'Submit request';
  }, 5000);
});

/* Painting names sync with the form */
const formPaint = $('#formPaint');

/* =========================================================
   Showroom (three.js)
   ========================================================= */
let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let carGroup = null;
let wheels = [];
let spotlights = [];
let projectorMat = null;
let taillightMat = null;
let particles = null;

let bodyMat = null;
const bodyColorTarget = new THREE.Color('#8f0f16');
let bodyColorReady = false;

let lightsOn = false;
let autoRotateOn = !prefersReducedMotion;
let lightMix = 0;
let heroVisible = true;
let heroRect = { width: 1, height: 1 };

let camTween = null;
let wheelVelocity = 0;
let dragging = false;
let lastAzimuth = 0;
let lastFrame = performance.now();
let baseRadius = 8;

const X_AXIS = new THREE.Vector3(1, 0, 0);
const VIEWS = {
  hero: { theta: 2.22, phi: 1.31, zoom: 1.0 },
  profile: { theta: Math.PI / 2, phi: 1.37, zoom: 1.02 },
  rear: { theta: 0.62, phi: 1.31, zoom: 1.0 },
};

const loadStart = performance.now();
let loadValue = 0.04;

function setLoadProgress(value) {
  loadValue = Math.max(loadValue, Math.min(1, value));
  loadBar.style.transform = `scaleX(${loadValue})`;
  loadPct.textContent = `${Math.round(loadValue * 100)}%`;
}

const creep = window.setInterval(() => {
  if (loadValue < 0.88) setLoadProgress(loadValue + (0.9 - loadValue) * 0.055);
}, 160);

let loadFinished = false;
function finishLoading() {
  if (loadFinished) return;
  loadFinished = true;
  clearInterval(creep);
  setLoadProgress(1);

  const minTime = 1050;
  const wait = Math.max(0, minTime - (performance.now() - loadStart));
  setTimeout(() => {
    loaderEl.classList.add('is-done');
    canvas.classList.add('is-ready');
    document.body.classList.add('is-ready');
    setTimeout(() => {
      if (loaderEl.parentNode) loaderEl.parentNode.removeChild(loaderEl);
    }, 1200);
  }, wait);
}

function failShowroom(message) {
  const label = loaderEl.querySelector('.loader-label');
  const note = loaderEl.querySelector('.loader-note');
  if (label) label.textContent = message;
  if (note) note.textContent = 'The showroom continues without the interactive model.';
  document.body.classList.add('is-ready');
  setTimeout(() => {
    loaderEl.classList.add('is-done');
    canvas.classList.add('is-ready');
  }, 900);
}

function createRadialTexture(size = 512, innerStop = 0.42) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.02, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(innerStop, 'rgba(255,255,255,0.85)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

function createParticleField() {
  const count = 240;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    const radius = 3.2 + Math.random() * 6.5;
    const angle = Math.random() * Math.PI * 2;
    positions[i * 3] = Math.cos(angle) * radius;
    positions[i * 3 + 1] = 0.25 + Math.random() * 3.8;
    positions[i * 3 + 2] = Math.sin(angle) * radius;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

  const mat = new THREE.PointsMaterial({
    color: 0xc9a96a,
    size: 0.035,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'dust';
  return points;
}

function getCarRadius() {
  if (!carGroup) return 2.45;
  const box = new THREE.Box3().setFromObject(carGroup);
  return box.getBoundingSphere(new THREE.Sphere()).radius;
}

function computeBaseRadius() {
  const vfov = THREE.MathUtils.degToRad(camera.fov);
  const halfV = vfov / 2;
  const halfH = Math.atan(Math.tan(halfV) * camera.aspect);
  const fitHalf = Math.min(halfV, halfH);
  const radius = (getCarRadius() / Math.sin(fitHalf)) * 1.06;
  baseRadius = THREE.MathUtils.clamp(radius, 6.8, 20);
  return baseRadius;
}

function resize() {
  if (!renderer || !camera) return;
  const rect = canvas.getBoundingClientRect();
  heroRect.width = Math.max(1, rect.width);
  heroRect.height = Math.max(1, rect.height);

  renderer.setSize(heroRect.width, heroRect.height, false);
  camera.aspect = heroRect.width / heroRect.height;
  camera.updateProjectionMatrix();

  computeBaseRadius();
  controls.minDistance = baseRadius * 0.55;
  controls.maxDistance = baseRadius * 1.9;

  // Keep the camera comfortably framed after orientation changes.
  const spherical = new THREE.Spherical().setFromVector3(
    camera.position.clone().sub(controls.target)
  );
  if (spherical.radius > baseRadius * 1.9 || spherical.radius < baseRadius * 0.55) {
    spherical.radius = baseRadius;
    camera.position.setFromSpherical(spherical).add(controls.target);
    controls.update();
  }
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function shortestDelta(a, b) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function moveCameraTo(viewName, duration = 1500) {
  const view = VIEWS[viewName] || VIEWS.hero;
  const from = new THREE.Spherical().setFromVector3(
    camera.position.clone().sub(controls.target)
  );
  const to = {
    radius: baseRadius * (view.zoom || 1),
    phi: view.phi,
    theta: from.theta + shortestDelta(from.theta, view.theta),
  };

  camTween = {
    from,
    to,
    start: performance.now(),
    duration,
  };
  if (controls) {
    controls.enabled = false;
    controls.autoRotate = false;
  }
  $$('.view-btn').forEach((btn) => btn.classList.remove('is-active'));
  if (viewName !== 'intro') {
    const active = $(`.view-btn[data-view="${viewName}"]`);
    if (active) active.classList.add('is-active');
  }
}

function cancelCameraTween() {
  if (!camTween) return;
  camTween = null;
  if (controls) {
    controls.enabled = true;
    controls.autoRotate = autoRotateOn;
    controls.update();
  }
}

function setAutoRotate(on) {
  autoRotateOn = on;
  const btn = $('#spinToggle');
  btn.classList.toggle('is-on', on);
  btn.setAttribute('aria-pressed', String(on));
  if (controls && !camTween) controls.autoRotate = on;
}

function setLights(on) {
  lightsOn = on;
  const btn = $('#lightsToggle');
  btn.classList.toggle('is-on', on);
  btn.setAttribute('aria-pressed', String(on));
}

function buildMaterials() {
  const paint = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#8f0f16'),
    metalness: 0.72,
    roughness: 0.26,
    clearcoat: 1,
    clearcoatRoughness: 0.045,
    envMapIntensity: 1.65,
  });
  paint.name = 'Paint';

  const chrome = new THREE.MeshStandardMaterial({
    color: 0xd9d9d9,
    metalness: 1,
    roughness: 0.1,
    envMapIntensity: 1.9,
  });
  chrome.name = 'Chrome';

  const alloy = new THREE.MeshStandardMaterial({
    color: 0x7e8288,
    metalness: 1,
    roughness: 0.22,
    envMapIntensity: 1.6,
  });
  alloy.name = 'Alloy';

  const rubber = new THREE.MeshStandardMaterial({
    color: 0x08080a,
    metalness: 0.06,
    roughness: 0.9,
    envMapIntensity: 0.6,
  });
  rubber.name = 'Rubber';

  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x0c131b,
    metalness: 0.9,
    roughness: 0.045,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
    transparent: true,
    opacity: 0.72,
    envMapIntensity: 2.1,
    side: THREE.DoubleSide,
  });
  glass.name = 'Glass';

  const taillight = new THREE.MeshStandardMaterial({
    color: 0x3a0507,
    emissive: new THREE.Color(0xff1a1a),
    emissiveIntensity: 1.05,
    metalness: 0.2,
    roughness: 0.25,
  });
  taillight.name = 'Taillight';
  taillightMat = taillight;

  const projector = new THREE.MeshStandardMaterial({
    color: 0x11151b,
    metalness: 0.9,
    roughness: 0.12,
    emissive: new THREE.Color(0xdce8ff),
    emissiveIntensity: 0,
    envMapIntensity: 1.5,
  });
  projector.name = 'Projector';
  projectorMat = projector;

  const signal = new THREE.MeshStandardMaterial({
    color: 0x2a1804,
    emissive: new THREE.Color(0xffa22e),
    emissiveIntensity: 0.6,
    metalness: 0.2,
    roughness: 0.35,
  });

  const carbon = new THREE.MeshStandardMaterial({
    color: 0x121214,
    metalness: 0.55,
    roughness: 0.34,
    envMapIntensity: 1.3,
  });

  const trim = new THREE.MeshStandardMaterial({
    color: 0x17171a,
    metalness: 0.45,
    roughness: 0.42,
  });

  const leather = new THREE.MeshStandardMaterial({
    color: 0x352723,
    metalness: 0.05,
    roughness: 0.78,
  });

  const leatherRed = new THREE.MeshStandardMaterial({
    color: 0x4a1b19,
    metalness: 0.05,
    roughness: 0.75,
  });

  const carpet = new THREE.MeshStandardMaterial({
    color: 0x0b0b0c,
    metalness: 0.05,
    roughness: 0.95,
  });

  const interiorDark = new THREE.MeshStandardMaterial({
    color: 0x141416,
    metalness: 0.2,
    roughness: 0.6,
  });

  const interiorLight = new THREE.MeshStandardMaterial({
    color: 0xcac4b4,
    emissive: new THREE.Color(0xfff3dc),
    emissiveIntensity: 0.35,
    metalness: 0.2,
    roughness: 0.5,
  });

  const goldTrim = new THREE.MeshStandardMaterial({
    color: 0xc9a96a,
    metalness: 0.9,
    roughness: 0.25,
    envMapIntensity: 1.4,
  });

  const blueTrim = new THREE.MeshStandardMaterial({
    color: 0x1a2c50,
    metalness: 0.7,
    roughness: 0.3,
  });

  bodyMat = paint;

  return {
    Body_Color: paint,
    metal_chrome: chrome,
    metal_gray: alloy,
    Tires: rubber,
    Glass_Gray: glass,
    Taillight_Glass: taillight,
    Projector_Glass: projector,
    Turn_Signal_LED: signal,
    Carbon_Fiber: carbon,
    plastic_gray: trim,
    Leather: leather,
    Leather_red: leatherRed,
    Carpet: carpet,
    Interior_dark: interiorDark,
    Interior_light: interiorLight,
    Ferrari_Yellow: goldTrim,
    _0098_DodgerBlue: blueTrim,
  };
}

function addHeadlights(size) {
  spotlights = [];
  const lampZ = -size.z / 2 + 0.12;
  const lampY = size.y * 0.5;
  const lampX = Math.max(0.55, size.x * 0.31);

  [-1, 1].forEach((side) => {
    const spot = new THREE.SpotLight(0xd7e5ff, 0, 28, 0.42, 0.75, 1.4);
    spot.position.set(side * lampX, lampY, lampZ);
    spot.target.position.set(side * lampX * 1.25, 0.02, lampZ - 9);
    spot.castShadow = false;
    carGroup.add(spot);
    carGroup.add(spot.target);
    spotlights.push(spot);
  });
}

function onModelLoaded(gltf) {
  const model = gltf.scene;
  const materialMap = buildMaterials();

  model.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.castShadow = true;
    obj.receiveShadow = true;

    const isArray = Array.isArray(obj.material);
    const source = isArray ? obj.material : [obj.material];
    const next = source.map((mat) => {
      const name = mat?.name || '';
      const replacement = materialMap[name];
      if (replacement) {
        if (name === 'Glass_Gray' || name === 'Taillight_Glass' || name === 'Projector_Glass') {
          obj.castShadow = false;
        }
        return replacement;
      }
      return mat;
    });
    obj.material = isArray ? next : next[0];
  });

  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());

  model.position.x -= center.x;
  model.position.z -= center.z;
  model.position.y -= box.min.y;

  carGroup = new THREE.Group();
  carGroup.add(model);
  carGroup.position.y = 0.012;
  scene.add(carGroup);

  ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'].forEach((name) => {
    const wheel = model.getObjectByName(name);
    if (wheel) wheels.push(wheel);
  });

  addHeadlights(size);

  // Native wheel instances (rims/tyres) for visual sparkle
  model.traverse((obj) => {
    if (obj.isMesh && obj.material && obj.material.name === 'Alloy') {
      obj.material.envMapIntensity = 1.8;
    }
  });

  computeBaseRadius();
  controls.target.set(0, size.y * 0.44, 0);
  controls.minDistance = baseRadius * 0.55;
  controls.maxDistance = baseRadius * 1.9;

  // Intro: settle from a wider, lower angle into the hero view.
  const intro = VIEWS.hero;
  const startSpherical = new THREE.Spherical(
    baseRadius * 1.32,
    intro.phi - 0.12,
    intro.theta + 0.4
  );
  camera.position.setFromSpherical(startSpherical).add(controls.target);
  controls.update();

  moveCameraTo('hero', 2600);
  $$('.view-btn').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.view === 'hero'));

  bodyColorReady = true;
  finishLoading();
}

function initShowroom() {
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
  } catch (err) {
    console.error('WebGL unavailable', err);
    failShowroom('WebGL is unavailable');
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x08080a, 0.04);

  camera = new THREE.PerspectiveCamera(38, 1, 0.1, 80);
  camera.position.set(4.8, 2.1, -6.2);

  /* Studio environment for crisp paint reflections */
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envRT.texture;
  pmrem.dispose();

  /* Lights */
  const hemi = new THREE.HemisphereLight(0xc6d4ee, 0x1a150f, 0.5);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xfff2df, 2.7);
  key.position.set(5.5, 8.5, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 1;
  key.shadow.camera.far = 30;
  key.shadow.camera.left = -6;
  key.shadow.camera.right = 6;
  key.shadow.camera.top = 6;
  key.shadow.camera.bottom = -6;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.02;
  key.shadow.radius = 3;
  scene.add(key);

  const rim = new THREE.DirectionalLight(0x9fb9ff, 1.8);
  rim.position.set(-7, 4.5, 6);
  scene.add(rim);

  const fill = new THREE.DirectionalLight(0xffd9a8, 0.65);
  fill.position.set(-2, 3.5, -8);
  scene.add(fill);

  /* Floor */
  const floorAlpha = createRadialTexture(1024, 0.5);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(34, 34),
    new THREE.MeshStandardMaterial({
      color: 0x040405,
      metalness: 0.12,
      roughness: 0.85,
      transparent: true,
      alphaMap: floorAlpha,
      envMapIntensity: 0.12,
      depthWrite: true,
    })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.008;
  floor.receiveShadow = true;
  scene.add(floor);

  /* Soft contact shadow */
  const contact = new THREE.Mesh(
    new THREE.PlaneGeometry(5.6, 2.9),
    new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.85,
      alphaMap: createRadialTexture(512, 0.32),
      depthWrite: false,
    })
  );
  contact.rotation.x = -Math.PI / 2;
  contact.position.y = 0.006;
  scene.add(contact);

  /* Display ring */
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(4.15, 4.17, 160),
    new THREE.MeshBasicMaterial({
      color: 0xc9a96a,
      transparent: true,
      opacity: 0.2,
      side: THREE.DoubleSide,
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.004;
  scene.add(ring);

  /* Warm light pool beneath the car */
  const pool = new THREE.Mesh(
    new THREE.PlaneGeometry(11, 7.6),
    new THREE.MeshBasicMaterial({
      color: 0x8a6f42,
      transparent: true,
      opacity: 0.14,
      alphaMap: createRadialTexture(512, 0.12),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  pool.rotation.x = -Math.PI / 2;
  pool.position.y = 0.001;
  scene.add(pool);

  particles = createParticleField();
  scene.add(particles);

  /* Controls */
  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.055;
  controls.enablePan = false;
  controls.rotateSpeed = 0.6;
  controls.zoomSpeed = 0.75;
  controls.minPolarAngle = 0.28;
  controls.maxPolarAngle = Math.PI / 2 - 0.045;
  controls.autoRotate = autoRotateOn;
  controls.autoRotateSpeed = 0.55;
  controls.target.set(0, 0.55, 0);

  if (isCoarsePointer) canvas.style.touchAction = 'pan-y';

  controls.addEventListener('start', () => {
    if (camTween) cancelCameraTween();
    $$('.view-btn').forEach((btn) => btn.classList.remove('is-active'));
  });

  /* Pointer feedback + wheel inertia */
  canvas.addEventListener('pointerdown', () => {
    dragging = true;
    canvas.classList.add('is-grabbing');
    lastAzimuth = controls.getAzimuthalAngle();
    if (camTween) cancelCameraTween();
  });
  const stopDragging = () => {
    dragging = false;
    canvas.classList.remove('is-grabbing');
  };
  window.addEventListener('pointerup', stopDragging);
  window.addEventListener('pointercancel', stopDragging);

  /* Resize */
  window.addEventListener('resize', resize);
  if ('ResizeObserver' in window) {
    new ResizeObserver(resize).observe(canvas);
  }
  resize();

  /* Load the car */
  setLoadProgress(0.08);
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('vendor/libs/draco/');
  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);
  gltfLoader.load(
    'assets/models/ferrari.glb',
    onModelLoaded,
    (event) => {
      if (event.lengthComputable && event.total > 0) {
        const p = 0.08 + (event.loaded / event.total) * 0.82;
        setLoadProgress(p);
      }
    },
    (err) => {
      console.error('Could not load the car model', err);
      failShowroom('The 3D model could not be loaded');
    }
  );

  /* Only render while the showroom is on screen */
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(
      (entries) => {
        heroVisible = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.02 }
    ).observe(hero);
  }

  /* UI: paint swatches */
  const swatches = $$('.swatch');
  const paintName = $('#paintName');
  const paintCode = $('#paintCode');

  swatches.forEach((swatch) => {
    swatch.addEventListener('click', () => {
      swatches.forEach((s) => {
        s.classList.toggle('is-active', s === swatch);
        s.setAttribute('aria-checked', String(s === swatch));
      });
      bodyColorTarget.set(swatch.dataset.color);
      paintName.textContent = swatch.dataset.name;
      paintCode.textContent = `${swatch.dataset.code} / 05`;

      if (formPaint) {
        const option = Array.from(formPaint.options).find(
          (o) => o.textContent === swatch.dataset.name
        );
        if (option) formPaint.value = option.value;
      }
    });
  });

  /* UI: views */
  $$('.view-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      setAutoRotate(false);
      moveCameraTo(btn.dataset.view);
    });
  });

  /* UI: toggles */
  const lightsBtn = $('#lightsToggle');
  const spinBtn = $('#spinToggle');

  lightsBtn.addEventListener('click', () => setLights(!lightsOn));
  spinBtn.addEventListener('click', () => setAutoRotate(!autoRotateOn));

  setAutoRotate(autoRotateOn);
  setLights(false);

  /* Render loop */
  renderer.setAnimationLoop(render);
}

function render(now) {
  const dt = Math.min((now - lastFrame) / 1000 || 0, 0.05);
  lastFrame = now;

  if (document.hidden || !heroVisible) return;

  /* Camera tween */
  if (camTween) {
    const t = Math.min(1, (now - camTween.start) / camTween.duration);
    const e = easeOutCubic(t);
    const { from, to } = camTween;
    const radius = THREE.MathUtils.lerp(from.radius, to.radius, e);
    const phi = THREE.MathUtils.lerp(from.phi, to.phi, e);
    const theta = THREE.MathUtils.lerp(from.theta, to.theta, e);

    camera.position.setFromSphericalCoords(radius, phi, theta).add(controls.target);
    camera.lookAt(controls.target);

    if (t >= 1) {
      camTween = null;
      controls.enabled = true;
      controls.autoRotate = autoRotateOn;
      controls.update();
    }
  } else {
    controls.update();
  }

  /* Paint colour transition */
  if (bodyMat && bodyColorReady) {
    bodyMat.color.lerp(bodyColorTarget, 1 - Math.exp(-6 * dt));
  }

  /* Headlights */
  const targetMix = lightsOn ? 1 : 0;
  if (Math.abs(lightMix - targetMix) > 0.001) {
    lightMix += (targetMix - lightMix) * Math.min(1, dt * 5);
    spotlights.forEach((spot) => {
      spot.intensity = lightMix * 55;
    });
    if (projectorMat) projectorMat.emissiveIntensity = lightMix * 4.5;
    if (taillightMat) taillightMat.emissiveIntensity = 1.05 + lightMix * 0.7;
  }

  /* Wheels respond to orbiting */
  if (controls) {
    const az = controls.getAzimuthalAngle();
    if (dragging && !camTween) {
      let delta = az - lastAzimuth;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      wheelVelocity += delta * 240;
    }
    lastAzimuth = az;
  }
  wheelVelocity *= Math.exp(-2.4 * dt);
  if (Math.abs(wheelVelocity) > 0.002) {
    const angle = wheelVelocity * dt;
    wheels.forEach((wheel) => wheel.rotateOnWorldAxis(X_AXIS, angle));
  }

  if (particles) particles.rotation.y += dt * 0.025;

  renderer.render(scene, camera);
}

initShowroom();

/* Lightweight diagnostics for local development */
window.__VELOCE__ = () => ({
  loaded: !!carGroup,
  wheels: wheels.length,
  camera: camera ? camera.position.toArray().map((n) => +n.toFixed(2)) : null,
  target: controls ? controls.target.toArray().map((n) => +n.toFixed(2)) : null,
  radius: baseRadius,
  lights: spotlights.length,
});
