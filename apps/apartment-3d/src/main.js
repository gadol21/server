import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import planData from './data/apartment_plan.json';
import blueprintSvgRaw from './data/blueprint.svg?raw';
import { createMaterials } from './textures.js';
import { createEnvironment } from './environment.js';
import { buildArchitecture } from './architecture.js';
import { buildFurniture } from './furniture.js';

const S = 0.01;
const EYE_HEIGHT = 1.62;
const PLAYER_RADIUS = 0.24;

// Curated room teleport viewpoints (x, z in meters, yaw in radians looking toward the highlight!)
// Note: yaw = 0 looks toward -Z (North), yaw = +PI/2 looks toward -X (West/Balcony), yaw = -PI/2 looks East (+X), yaw = PI looks South (+Z)
const ROOM_VIEWS = [
  { id: 'living_room',   label: 'סלון',         x: 6.20, z: 8.60, yaw: 0.72,  pitch: -0.07 },
  { id: 'kitchen',       label: 'מטבח ואי',     x: 6.35, z: 8.05, yaw: 2.38,  pitch: -0.14 },
  { id: 'balcony',       label: 'מרפסת 20 מ"ר', x: 0.35, z: 5.85, yaw: 3.05,  pitch: -0.10 },
  { id: 'dining_area',   label: 'פינת אוכל',    x: 5.45, z: 5.85, yaw: -2.20, pitch: -0.10 },
  { id: 'master_bedroom',label: 'חדר הורים',    x: 3.35, z: 2.75, yaw: 0.65,  pitch: -0.08 },
  { id: 'master_bath',   label: 'רחצה הורים',   x: 1.32, z: 3.48, yaw: -2.42, pitch: -0.18 },
  { id: 'bedroom_mid',   label: 'חדר צפוני',    x: 5.85, z: 3.05, yaw: 0.35,  pitch: -0.08 },
  { id: 'main_bath',     label: 'אמבטיה',       x: 8.05, z: 3.35, yaw: 0.08,  pitch: -0.10 },
  { id: 'bedroom_east',  label: 'חדר מזרחי',    x: 10.10,z: 3.05, yaw: -0.35, pitch: -0.08 },
  { id: 'mamad',         label: 'ממ"ד',         x: 11.45,z: 5.10, yaw: -2.45, pitch: -0.10 },
  { id: 'guest_wc',      label: 'שירותי אורחים', x: 9.65, z: 6.05, yaw: -2.95, pitch: -0.12 },
  { id: 'entry',         label: 'כניסה',        x: 8.15, z: 10.35,yaw: 0.88,  pitch: -0.06 },
];

// --- Renderer & Scene Setup ---
const canvas = document.getElementById('gl-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.88;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();

// Realistic PBR Environment Map (IBL) via RoomEnvironment — gives glass, marble, brass & porcelain real reflections!
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.36;

// 56° FOV mimics a natural 28mm architectural photography lens with minimal edge distortion
const camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.08, 260);

function renderFrame() {
  renderer.render(scene, camera);
}

// Build world
const mats = createMaterials();
const env = createEnvironment(scene);
const arch = buildArchitecture(scene, planData, mats);
buildFurniture(scene, planData, mats);
env.setLightingMode('day', renderer);

// --- Dollhouse OrbitControls (active only in dollhouse mode) ---
const orbitControls = new OrbitControls(camera, canvas);
orbitControls.enableDamping = true;
orbitControls.dampingFactor = 0.07;
orbitControls.maxPolarAngle = Math.PI * 0.46;
orbitControls.minDistance = 4.5;
orbitControls.maxDistance = 28;
orbitControls.target.set(6.2, 0.8, 5.8);
orbitControls.enabled = false;

// --- First-Person State & Smooth Glide ---
let mode = 'walk'; // 'walk' | 'dollhouse' | 'cad'
const player = {
  x: ROOM_VIEWS[0].x,
  z: ROOM_VIEWS[0].z,
  yaw: ROOM_VIEWS[0].yaw,
  pitch: ROOM_VIEWS[0].pitch,
  targetYaw: ROOM_VIEWS[0].yaw,
  targetPitch: ROOM_VIEWS[0].pitch,
  glide: null, // { fromX, fromZ, toX, toZ, fromYaw, toYaw, fromPitch, toPitch, t, dur }
};

function applyFirstPersonCamera() {
  camera.position.set(player.x, EYE_HEIGHT, player.z);
  const euler = new THREE.Euler(player.pitch, player.yaw, 0, 'YXZ');
  camera.quaternion.setFromEuler(euler);
}
applyFirstPersonCamera();

// Floor Hover Ring Marker (Matterport-style click-to-walk indicator!)
const ringGeo = new THREE.RingGeometry(0.14, 0.21, 32);
const ringMat = new THREE.MeshBasicMaterial({ color: 0xc8a265, side: THREE.DoubleSide, transparent: true, opacity: 0.8 });
const floorMarker = new THREE.Mesh(ringGeo, ringMat);
floorMarker.rotation.x = -Math.PI / 2;
floorMarker.position.y = 0.025;
floorMarker.visible = false;
scene.add(floorMarker);

// --- Collision Check (smooth sliding along walls) ---
function collides(nx, nz) {
  for (const c of arch.colliders) {
    if (nx + PLAYER_RADIUS > c.minX && nx - PLAYER_RADIUS < c.maxX &&
        nz + PLAYER_RADIUS > c.minZ && nz - PLAYER_RADIUS < c.maxZ) {
      return true;
    }
  }
  return false;
}

// --- Smooth Room Flight / Teleport ---
function shortestAngleDelta(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function flyToView(view) {
  if (mode !== 'walk') setMode('walk');
  player.glide = {
    fromX: player.x,
    fromZ: player.z,
    toX: view.x,
    toZ: view.z,
    fromYaw: player.yaw,
    toYaw: player.yaw + shortestAngleDelta(player.yaw, view.yaw),
    fromPitch: player.pitch,
    toPitch: view.pitch,
    t: 0,
    dur: 0.72,
  };
  highlightRoomChip(view.id);
}

function glideToPoint(tx, tz) {
  if (collides(tx, tz)) return;
  player.glide = {
    fromX: player.x,
    fromZ: player.z,
    toX: tx,
    toZ: tz,
    fromYaw: player.yaw,
    toYaw: player.targetYaw,
    fromPitch: player.pitch,
    toPitch: player.targetPitch,
    t: 0,
    dur: Math.min(0.85, Math.max(0.32, Math.hypot(tx - player.x, tz - player.z) * 0.2)),
  };
}

// --- Keyboard Movement ---
const keys = new Set();
window.addEventListener('keydown', (e) => {
  if (e.target.closest('dialog')) return;
  keys.add(e.code);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));

// --- Pointer / Touch Look + Floor Click + Door Click + 3D Measuring Tool ---
let isDragging = false;
let dragMoved = 0;
let lastX = 0, lastY = 0;

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

// 3D Measuring Tool State
let measureActive = false;
let measurePoints = [];
const measureGroup = new THREE.Group();
scene.add(measureGroup);

const measureHud = document.getElementById('measure-hud');
const measureText = document.getElementById('measure-text');
const btnMeasure = document.getElementById('btn-measure');

function clearMeasurements() {
  measurePoints = [];
  while (measureGroup.children.length) measureGroup.remove(measureGroup.children[0]);
  measureText.textContent = 'לחץ על נקודה ראשונה למדידה';
}

function addMeasurePoint(pt) {
  if (measurePoints.length >= 2) clearMeasurements();
  measurePoints.push(pt.clone());
  const dot = new THREE.Mesh(
    new THREE.SphereGeometry(0.045, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0xe11d48 })
  );
  dot.position.copy(pt);
  measureGroup.add(dot);

  if (measurePoints.length === 1) {
    measureText.textContent = 'נקודה 1 נבחרה — לחץ על נקודה שנייה';
  } else {
    const [p1, p2] = measurePoints;
    const lineGeo = new THREE.BufferGeometry().setFromPoints([p1, p2]);
    const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0xe11d48 }));
    measureGroup.add(line);
    const distCm = Math.round(p1.distanceTo(p2) * 100);
    measureText.textContent = `מרחק מדוד: ${distCm} ס"מ (${(distCm / 100).toFixed(2)} מ')`;
  }
}

function setPointerFromEvent(e) {
  const rect = canvas.getBoundingClientRect();
  pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
}

canvas.addEventListener('pointerdown', (e) => {
  if (mode === 'cad') return;
  isDragging = true;
  dragMoved = 0;
  lastX = e.clientX;
  lastY = e.clientY;
  canvas.setPointerCapture(e.pointerId);
});

canvas.addEventListener('pointermove', (e) => {
  if (mode === 'cad') return;
  if (isDragging && mode === 'walk') {
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    dragMoved += Math.abs(dx) + Math.abs(dy);
    player.glide = null;
    player.targetYaw += dx * 0.0042;
    player.targetPitch = Math.max(-1.05, Math.min(1.05, player.targetPitch + dy * 0.0036));
  } else if (mode === 'walk' && !measureActive) {
    // Show subtle floor teleport target ring
    setPointerFromEvent(e);
    raycaster.setFromCamera(pointerNDC, camera);
    const hits = raycaster.intersectObjects(arch.walkableMeshes, false);
    if (hits.length > 0 && hits[0].distance < 11) {
      floorMarker.position.set(hits[0].point.x, hits[0].point.y + 0.02, hits[0].point.z);
      floorMarker.visible = true;
    } else {
      floorMarker.visible = false;
    }
  }
});

canvas.addEventListener('pointerup', (e) => {
  if (mode === 'cad') return;
  const wasClick = dragMoved < 7;
  isDragging = false;
  if (!wasClick) return;

  setPointerFromEvent(e);
  raycaster.setFromCamera(pointerNDC, camera);

  // Measure mode
  if (measureActive) {
    const hits = raycaster.intersectObjects(arch.archGroup.children, true);
    if (hits.length > 0) addMeasurePoint(hits[0].point);
    return;
  }

  // Click on any door to toggle open/close
  const doorMeshes = arch.interactiveDoors.map((d) => d.leaf);
  const doorHits = raycaster.intersectObjects(doorMeshes, false);
  if (doorHits.length > 0 && doorHits[0].distance < 6.0) {
    const id = doorHits[0].object.userData.doorId;
    const door = arch.interactiveDoors.find((d) => d.id === id);
    if (door) door.isOpen = !door.isOpen;
    return;
  }

  // Click on floor: glide in walk mode, OR drop into walk mode from dollhouse!
  const floorHits = raycaster.intersectObjects(arch.walkableMeshes, false);
  if (floorHits.length > 0) {
    const pt = floorHits[0].point;
    if (mode === 'walk') {
      glideToPoint(pt.x, pt.z);
    } else if (mode === 'dollhouse') {
      if (!collides(pt.x, pt.z)) {
        player.x = pt.x;
        player.z = pt.z;
        setMode('walk');
      }
    }
  }
});

// Mouse wheel forward/backward nudge in walk mode
canvas.addEventListener('wheel', (e) => {
  if (mode !== 'walk') return;
  e.preventDefault();
  player.glide = null;
  const step = -Math.sign(e.deltaY) * 0.45;
  const fx = -Math.sin(player.yaw) * step;
  const fz = -Math.cos(player.yaw) * step;
  if (!collides(player.x + fx, player.z)) player.x += fx;
  if (!collides(player.x, player.z + fz)) player.z += fz;
}, { passive: false });

// --- Mode Switching ---
const canvasWrap = document.getElementById('canvas-wrap');
const cadView = document.getElementById('cad-view');
const btnWalk = document.getElementById('btn-mode-walk');
const btnDollhouse = document.getElementById('btn-mode-dollhouse');
const btnCad = document.getElementById('btn-mode-cad');
const controlsHint = document.getElementById('controls-hint');

function setMode(nextMode) {
  mode = nextMode;
  btnWalk.classList.toggle('active', mode === 'walk');
  btnDollhouse.classList.toggle('active', mode === 'dollhouse');
  btnCad.classList.toggle('active', mode === 'cad');
  btnWalk.setAttribute('aria-pressed', String(mode === 'walk'));
  btnDollhouse.setAttribute('aria-pressed', String(mode === 'dollhouse'));
  btnCad.setAttribute('aria-pressed', String(mode === 'cad'));

  cadView.classList.toggle('hidden', mode !== 'cad');
  canvasWrap.classList.toggle('hidden', mode === 'cad');

  if (mode === 'walk') {
    arch.ceilingGroup.visible = true;
    orbitControls.enabled = false;
    applyFirstPersonCamera();
    controlsHint.innerHTML = '<span><strong>WASD / חיצים</strong> הליכה</span><span>•</span><span><strong>גרירת עכבר</strong> מבט 360°</span><span>•</span><span><strong>לחיצה על הרצפה</strong> מעבר חלק</span><span>•</span><span><strong>לחיצה על דלת</strong> פתיחה/סגירה</span>';
  } else if (mode === 'dollhouse') {
    arch.ceilingGroup.visible = false;
    floorMarker.visible = false;
    player.glide = null;
    camera.position.set(1.2, 13.5, 16.5);
    orbitControls.target.set(6.2, 0.5, 5.8);
    orbitControls.enabled = true;
    orbitControls.update();
    controlsHint.innerHTML = '<span><strong>גרירה</strong> סיבוב 360°</span><span>•</span><span><strong>גלגלת</strong> זום</span><span>•</span><span><strong>לחיצה על חדר</strong> כניסה לסיור רגלי</span>';
  }
}

btnWalk.addEventListener('click', () => setMode('walk'));
btnDollhouse.addEventListener('click', () => setMode('dollhouse'));
btnCad.addEventListener('click', () => setMode('cad'));

// --- Lighting Mode Buttons ---
const lightBtns = {
  day: document.getElementById('btn-light-day'),
  sunset: document.getElementById('btn-light-sunset'),
  evening: document.getElementById('btn-light-evening'),
};
Object.entries(lightBtns).forEach(([lm, btn]) => {
  btn.addEventListener('click', () => {
    env.setLightingMode(lm, renderer);
    Object.entries(lightBtns).forEach(([k, b]) => {
      b.classList.toggle('active', k === lm);
      b.setAttribute('aria-pressed', String(k === lm));
    });
  });
});

// --- Measure & Doors Toggle Buttons ---
btnMeasure.addEventListener('click', () => {
  measureActive = !measureActive;
  btnMeasure.setAttribute('aria-pressed', String(measureActive));
  measureHud.classList.toggle('hidden', !measureActive);
  if (!measureActive) clearMeasurements();
});
document.getElementById('btn-measure-clear').addEventListener('click', clearMeasurements);

let allDoorsOpen = true;
const btnDoors = document.getElementById('btn-doors');
btnDoors.addEventListener('click', () => {
  allDoorsOpen = !allDoorsOpen;
  btnDoors.setAttribute('aria-pressed', String(allDoorsOpen));
  btnDoors.textContent = allDoorsOpen ? 'דלתות פתוחות' : 'דלתות סגורות';
  arch.interactiveDoors.forEach((d) => {
    if (d.id !== 'door_entrance') d.isOpen = allDoorsOpen;
  });
});

// --- Room Quick-Teleport Strip ---
const roomButtonsEl = document.getElementById('room-buttons');
const chipMap = new Map();
ROOM_VIEWS.forEach((v, idx) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'room-chip' + (idx === 0 ? ' active' : '');
  b.textContent = v.label;
  b.addEventListener('click', () => flyToView(v));
  roomButtonsEl.appendChild(b);
  chipMap.set(v.id, b);
});

function highlightRoomChip(roomId) {
  chipMap.forEach((btn, id) => btn.classList.toggle('active', id === roomId));
}

// --- Live Current Room Badge ---
const badgeName = document.getElementById('room-badge-name');
const badgeDim = document.getElementById('room-badge-dim');

function detectCurrentRoom(px, pz) {
  const cx = px / S, cy = pz / S;
  for (const r of planData.rooms) {
    if (cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h) return r;
    if (r.extra_rect) {
      const er = r.extra_rect;
      if (cx >= er.x && cx <= er.x + er.w && cy >= er.y && cy <= er.y + er.h) return r;
    }
  }
  return null;
}

// --- Interactive Live Mini-Map ---
const miniCanvas = document.getElementById('minimap');
const mctx = miniCanvas.getContext('2d');
const MM_SCALE = 0.122; // cm -> canvas px
const MM_OX = 26;
const MM_OY = 18;

function planToMini(cmX, cmY) {
  return [MM_OX + cmX * MM_SCALE, MM_OY + cmY * MM_SCALE];
}
function miniToMeters(mx, my) {
  return [(mx - MM_OX) / MM_SCALE * S, (my - MM_OY) / MM_SCALE * S];
}

function drawMinimap() {
  mctx.clearRect(0, 0, miniCanvas.width, miniCanvas.height);
  // Rooms fill
  for (const r of planData.rooms) {
    const [rx, ry] = planToMini(r.x, r.y);
    mctx.fillStyle = r.floor_type === 'deck' ? '#3d3326' : (r.floor_type === 'wet_tile' ? '#2c373d' : '#2a2824');
    mctx.fillRect(rx, ry, r.w * MM_SCALE, r.h * MM_SCALE);
    if (r.extra_rect) {
      const [ex, ey] = planToMini(r.extra_rect.x, r.extra_rect.y);
      mctx.fillRect(ex, ey, r.extra_rect.w * MM_SCALE, r.extra_rect.h * MM_SCALE);
    }
  }
  // Walls
  for (const w of planData.walls) {
    const [wx, wy] = planToMini(w.x1, w.y1);
    mctx.fillStyle = w.type === 'mamad' ? '#c8a265' : (w.type === 'exterior' ? '#dcd4c6' : '#8d8578');
    mctx.fillRect(wx, wy, Math.max(1.4, (w.x2 - w.x1) * MM_SCALE), Math.max(1.4, (w.y2 - w.y1) * MM_SCALE));
  }
  // Player FOV cone + glowing gold position dot
  const [px, py] = planToMini(player.x / S, player.z / S);
  const lookAngle = Math.atan2(-Math.cos(player.yaw), -Math.sin(player.yaw));
  mctx.save();
  mctx.beginPath();
  mctx.moveTo(px, py);
  mctx.arc(px, py, 24, lookAngle - 0.52, lookAngle + 0.52);
  mctx.closePath();
  mctx.fillStyle = 'rgba(200, 162, 101, 0.34)';
  mctx.fill();
  mctx.restore();

  mctx.beginPath();
  mctx.arc(px, py, 4.5, 0, Math.PI * 2);
  mctx.fillStyle = '#e5be78';
  mctx.fill();
  mctx.strokeStyle = '#141311';
  mctx.lineWidth = 1.6;
  mctx.stroke();
}

miniCanvas.addEventListener('click', (e) => {
  const rect = miniCanvas.getBoundingClientRect();
  const mx = (e.clientX - rect.left) * (miniCanvas.width / rect.width);
  const my = (e.clientY - rect.top) * (miniCanvas.height / rect.height);
  const [tx, tz] = miniToMeters(mx, my);
  if (!collides(tx, tz)) {
    if (mode !== 'walk') setMode('walk');
    glideToPoint(tx, tz);
  }
});

// --- 2D CAD Blueprint Pan & Zoom + SVG Download ---
const cadHolder = document.getElementById('cad-svg-holder');
const cadStage = document.getElementById('cad-pan-stage');
cadHolder.innerHTML = blueprintSvgRaw;

let cadZoom = 1, cadPanX = 0, cadPanY = 0;
let cadDrag = false, cadLastX = 0, cadLastY = 0;

function updateCadTransform() {
  cadHolder.style.transform = `translate(${cadPanX}px, ${cadPanY}px) scale(${cadZoom})`;
}
document.getElementById('btn-cad-zoom-in').addEventListener('click', () => { cadZoom = Math.min(3.5, cadZoom * 1.25); updateCadTransform(); });
document.getElementById('btn-cad-zoom-out').addEventListener('click', () => { cadZoom = Math.max(0.6, cadZoom / 1.25); updateCadTransform(); });
document.getElementById('btn-cad-reset').addEventListener('click', () => { cadZoom = 1; cadPanX = 0; cadPanY = 0; updateCadTransform(); });

cadStage.addEventListener('pointerdown', (e) => { cadDrag = true; cadLastX = e.clientX; cadLastY = e.clientY; });
window.addEventListener('pointermove', (e) => {
  if (!cadDrag) return;
  cadPanX += e.clientX - cadLastX;
  cadPanY += e.clientY - cadLastY;
  cadLastX = e.clientX; cadLastY = e.clientY;
  updateCadTransform();
});
window.addEventListener('pointerup', () => { cadDrag = false; });
cadStage.addEventListener('wheel', (e) => {
  e.preventDefault();
  cadZoom = Math.max(0.6, Math.min(3.8, cadZoom * (e.deltaY < 0 ? 1.12 : 0.89)));
  updateCadTransform();
}, { passive: false });

document.getElementById('btn-cad-download').addEventListener('click', () => {
  const blob = new Blob([blueprintSvgRaw], { type: 'image/svg+xml;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'erez_tirosh_apt17_blueprint.svg';
  a.click();
  URL.revokeObjectURL(a.href);
});

// --- Technical Specification Native Dialog ---
const specDialog = document.getElementById('spec-dialog');
const specBody = document.getElementById('spec-body');
const specSections = [
  ['הדירה והגמרים', planData.specification.apartment],
  ['מטבח סמל / אביבי', planData.specification.kitchen],
  ['חדרי רחצה וכלים סניטריים', planData.specification.bathrooms],
  ['אלומיניום וזיגוג', planData.specification.aluminum],
  ['מרפסת שמש (20 מ"ר)', planData.specification.balcony],
];
specBody.innerHTML = specSections.map(([title, items]) => `
  <section class="spec-card">
    <h3>${title}</h3>
    <ul>${items.map((it) => `<li>${it}</li>`).join('')}</ul>
  </section>
`).join('');

document.getElementById('btn-spec').addEventListener('click', () => specDialog.showModal());

// --- Cinema / Photo Mode (clean full-screen view) ---
const btnPhoto = document.getElementById('btn-photo');
const btnExitPhoto = document.getElementById('btn-exit-photo');
function setPhotoMode(on) {
  document.body.classList.toggle('photo-mode', on);
  btnPhoto.setAttribute('aria-pressed', String(on));
  btnExitPhoto.classList.toggle('hidden', !on);
}
btnPhoto.addEventListener('click', () => setPhotoMode(!document.body.classList.contains('photo-mode')));
btnExitPhoto.addEventListener('click', () => setPhotoMode(false));
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyH' && !e.target.closest('dialog')) {
    setPhotoMode(!document.body.classList.contains('photo-mode'));
  }
});

// --- Resize Handler ---
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Expose debug hook for automated visual QA screenshots
let renderPaused = false;
window.__APT17 = {
  flyToInstant(roomId) {
    const v = ROOM_VIEWS.find((r) => r.id === roomId) || ROOM_VIEWS[0];
    setMode('walk');
    player.glide = null;
    player.x = v.x;
    player.z = v.z;
    player.yaw = player.targetYaw = v.yaw;
    player.pitch = player.targetPitch = v.pitch;
    applyFirstPersonCamera();
    highlightRoomChip(v.id);
    const curRoom = detectCurrentRoom(player.x, player.z);
    if (curRoom) {
      badgeName.textContent = curRoom.name_he;
      badgeDim.textContent = `${curRoom.dim_label} ס"מ`;
    }
    drawMinimap();
    renderFrame();
  },
  setMode(m) {
    setMode(m);
    if (m === 'dollhouse') {
      orbitControls.update();
      renderFrame();
    }
  },
  setLighting(lm) {
    env.setLightingMode(lm, renderer);
    Object.entries(lightBtns).forEach(([k, b]) => {
      b.classList.toggle('active', k === lm);
      b.setAttribute('aria-pressed', String(k === lm));
    });
    renderFrame();
  },
  setPhotoMode,
  setPaused(flag) { renderPaused = !!flag; },
  renderNow() { renderFrame(); },
};

// --- Main Render Loop ---
const clock = new THREE.Clock();

function animate() {
  requestAnimationFrame(animate);
  if (renderPaused) return;
  const dt = Math.min(clock.getDelta(), 0.05);

  // Gently spin balcony ceiling fan
  if (arch.fanBlades) arch.fanBlades.rotation.y += dt * 1.15;

  // Smoothly animate interactive doors
  for (const d of arch.interactiveDoors) {
    const target = d.isOpen ? d.openAngle : d.closedAngle;
    d.currentAngle += (target - d.currentAngle) * Math.min(1, dt * 8);
    d.pivot.rotation.y = d.currentAngle;
  }

  if (mode === 'walk') {
    if (player.glide) {
      const g = player.glide;
      g.t += dt / g.dur;
      const u = Math.min(1, g.t);
      const ease = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
      player.x = g.fromX + (g.toX - g.fromX) * ease;
      player.z = g.fromZ + (g.toZ - g.fromZ) * ease;
      player.yaw = player.targetYaw = g.fromYaw + (g.toYaw - g.fromYaw) * ease;
      player.pitch = player.targetPitch = g.fromPitch + (g.toPitch - g.fromPitch) * ease;
      if (u >= 1) player.glide = null;
    } else {
      // Smooth look damping
      player.yaw += (player.targetYaw - player.yaw) * Math.min(1, dt * 14);
      player.pitch += (player.targetPitch - player.pitch) * Math.min(1, dt * 14);

      // Keyboard WASD / Arrows walking with wall sliding
      const speed = (keys.has('ShiftLeft') || keys.has('ShiftRight')) ? 3.8 : 2.35;
      let fwd = 0, strafe = 0;
      if (keys.has('KeyW') || keys.has('ArrowUp')) fwd += 1;
      if (keys.has('KeyS') || keys.has('ArrowDown')) fwd -= 1;
      if (keys.has('KeyD') || keys.has('ArrowRight')) strafe += 1;
      if (keys.has('KeyA') || keys.has('ArrowLeft')) strafe -= 1;

      if (fwd !== 0 || strafe !== 0) {
        const len = Math.hypot(fwd, strafe);
        fwd /= len; strafe /= len;
        const sinY = Math.sin(player.yaw), cosY = Math.cos(player.yaw);
        const dx = (-sinY * fwd + cosY * strafe) * speed * dt;
        const dz = (-cosY * fwd - sinY * strafe) * speed * dt;
        if (!collides(player.x + dx, player.z)) player.x += dx;
        if (!collides(player.x, player.z + dz)) player.z += dz;
      }
    }
    applyFirstPersonCamera();
  } else if (mode === 'dollhouse') {
    orbitControls.update();
  }

  // Update room badge & mini-map
  const curRoom = detectCurrentRoom(player.x, player.z);
  if (curRoom) {
    badgeName.textContent = curRoom.name_he;
    badgeDim.textContent = `${curRoom.dim_label} ס"מ`;
  }
  drawMinimap();

  if (mode !== 'cad') {
    renderFrame();
  }
}

animate();
