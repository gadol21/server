import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import planData from './data/apartment_plan.json';
import blueprintSvgRaw from './data/blueprint.svg?raw';
import { createMaterials } from './textures.js';
import { createEnvironment } from './environment.js';
import { buildArchitecture } from './architecture.js';
import { buildBuildingShell } from './buildingShell.js';
import { buildFurniture } from './furniture.js';

const S = 0.01;
const EYE_HEIGHT = 1.62;
const PLAYER_RADIUS = 0.24;

// Curated room teleport viewpoints (x, z in meters, yaw in radians looking toward the highlight)
// yaw = 0 looks North (-Z), +PI/2 looks West (-X/Balcony), -PI/2 looks East (+X), PI looks South (+Z)
const ROOM_VIEWS = [
  { id: 'living_room',   label: 'סלון',         x: 6.20, z: 8.60, yaw: 0.72,  pitch: -0.07 },
  { id: 'kitchen',       label: 'מטבח ואי',     x: 6.50, z: 8.40, yaw: 2.24,  pitch: -0.15 },
  { id: 'balcony',       label: 'מרפסת 20 מ"ר', x: 0.35, z: 5.85, yaw: 2.85,  pitch: -0.08 },
  { id: 'dining_area',   label: 'פינת אוכל',    x: 5.45, z: 5.85, yaw: -2.20, pitch: -0.10 },
  { id: 'master_bedroom',label: 'חדר הורים',    x: 3.16, z: 2.82, yaw: 0.78,  pitch: -0.10 },
  { id: 'master_bath',   label: 'רחצה הורים',   x: 1.32, z: 3.56, yaw: -2.42, pitch: -0.18 },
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

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.36;

// Responsive ArchViz lens: 56° on landscape desktop, smoothly widening up to 68° on tall portrait phones
function computeFov(aspect) {
  return aspect < 0.85 ? Math.min(70, 56 + (0.85 - aspect) * 32) : 56;
}
const initAspect = window.innerWidth / window.innerHeight;
const camera = new THREE.PerspectiveCamera(computeFov(initAspect), initAspect, 0.08, 300);

function renderFrame() {
  renderer.render(scene, camera);
}

// Build world
const mats = createMaterials();
const env = createEnvironment(scene);
const arch = buildArchitecture(scene, planData, mats);
const shell = buildBuildingShell(scene, mats);
const furn = buildFurniture(scene, planData, mats);
env.setLightingMode('day', renderer);

// --- Dollhouse & Exterior Building OrbitControls ---
const orbitControls = new OrbitControls(camera, canvas);
orbitControls.enableDamping = true;
orbitControls.dampingFactor = 0.07;
orbitControls.maxPolarAngle = Math.PI * 0.46;
orbitControls.minDistance = 4.5;
orbitControls.maxDistance = 28;
orbitControls.target.set(6.2, 0.8, 5.8);
orbitControls.enabled = false;

// --- First-Person State & Smooth Glide ---
let mode = 'walk'; // 'walk' | 'dollhouse' | 'building' | 'cad'
const player = {
  x: ROOM_VIEWS[0].x,
  z: ROOM_VIEWS[0].z,
  yaw: ROOM_VIEWS[0].yaw,
  pitch: ROOM_VIEWS[0].pitch,
  targetYaw: ROOM_VIEWS[0].yaw,
  targetPitch: ROOM_VIEWS[0].pitch,
  glide: null,
};

function applyFirstPersonCamera() {
  const onBalcony = player.x < 1.70 && player.z >= 4.89;
  camera.position.set(player.x, EYE_HEIGHT - (onBalcony ? 0.04 : 0), player.z);
  const euler = new THREE.Euler(player.pitch, player.yaw, 0, 'YXZ');
  camera.quaternion.setFromEuler(euler);
}
applyFirstPersonCamera();

// Floor Hover Ring Marker (Matterport-style click-to-walk indicator)
const floorMarker = new THREE.Mesh(
  new THREE.RingGeometry(0.14, 0.21, 32),
  new THREE.MeshBasicMaterial({ color: 0xc8a265, side: THREE.DoubleSide, transparent: true, opacity: 0.8 })
);
floorMarker.rotation.x = -Math.PI / 2;
floorMarker.position.y = 0.025;
floorMarker.visible = false;
scene.add(floorMarker);

// --- Collision Check ---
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
  if (e.code === 'KeyF') {
    e.preventDefault();
    toggleFpsMode();
  } else if (e.code === 'KeyH') {
    setPhotoMode(!document.body.classList.contains('photo-mode'));
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.code));

// --- PC Fullscreen + First-Person Game Pointer Lock Mode ---
const btnFps = document.getElementById('btn-fps');
const fpsCrosshair = document.getElementById('fps-crosshair');
const fpsBanner = document.getElementById('fps-banner');
let isPointerLocked = false;
let fpsBannerTimer = null;

function updateFpsUI() {
  isPointerLocked = document.pointerLockElement === canvas;
  const isFull = !!document.fullscreenElement;
  const active = isPointerLocked || isFull;
  if (btnFps) {
    btnFps.setAttribute('aria-pressed', String(active));
    btnFps.textContent = isPointerLocked ? 'יציאה מ-FPS (Esc)' : (isFull ? 'נעל עכבר FPS' : 'מסך מלא FPS');
  }
  fpsCrosshair.classList.toggle('hidden', !isPointerLocked);
  if (isPointerLocked) {
    floorMarker.visible = false;
    fpsBanner.classList.remove('hidden');
    clearTimeout(fpsBannerTimer);
    fpsBannerTimer = setTimeout(() => fpsBanner.classList.add('hidden'), 4200);
  } else {
    fpsBanner.classList.add('hidden');
  }
}

async function toggleFpsMode() {
  if (isPointerLocked) {
    document.exitPointerLock?.();
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    return;
  }
  if (mode !== 'walk') setMode('walk');
  closeMobileTools();
  try {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      await document.documentElement.requestFullscreen();
    }
  } catch {
    // Continue into pointer lock even if fullscreen is blocked by embed policy
  }
  try {
    canvas.requestPointerLock?.();
  } catch {
    // Fallback to click-drag look if pointer lock is unsupported
  }
}

if (btnFps) btnFps.addEventListener('click', toggleFpsMode);
document.addEventListener('pointerlockchange', updateFpsUI);
document.addEventListener('fullscreenchange', updateFpsUI);

// Free mouse-look without clicking while Pointer Lock is active (just like an FPS game!)
document.addEventListener('mousemove', (e) => {
  if (!isPointerLocked || mode !== 'walk') return;
  const dx = e.movementX || 0;
  const dy = e.movementY || 0;
  // Guard against browser cursor-warp spikes on lock entry
  if (Math.abs(dx) > 260 || Math.abs(dy) > 260) return;
  player.glide = null;
  player.targetYaw -= dx * 0.0022;
  player.targetPitch = Math.max(-1.12, Math.min(1.12, player.targetPitch - dy * 0.0020));
});

// --- Pointer / Touch Look + Floor Click + Door Click + 3D Measuring Tool ---
let lookPointerId = null;
let dragMoved = 0;
let downX = 0, downY = 0;
let lastX = 0, lastY = 0;
let downTime = 0;
const activePointers = new Set();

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
  closeMobileTools();
  activePointers.add(e.pointerId);

  // Any multi-touch gesture (e.g. pinch-to-zoom in Dollhouse) cancels click-to-teleport
  if (activePointers.size > 1) {
    lookPointerId = null;
    return;
  }

  // In FPS Pointer Lock mode, left click interacts with whatever is under the center crosshair!
  if (isPointerLocked) {
    pointerNDC.set(0, 0);
    raycaster.setFromCamera(pointerNDC, camera);
    if (measureActive) {
      const hits = raycaster.intersectObjects(arch.archGroup.children, true);
      if (hits.length > 0) addMeasurePoint(hits[0].point);
      return;
    }
    const doorMeshes = arch.interactiveDoors.map((d) => d.leaf);
    const doorHits = raycaster.intersectObjects(doorMeshes, false);
    if (doorHits.length > 0 && doorHits[0].distance < 5.0) {
      const id = doorHits[0].object.userData.doorId;
      const door = arch.interactiveDoors.find((d) => d.id === id);
      if (door) door.isOpen = !door.isOpen;
    }
    return;
  }

  // Ignore right-click / middle-click (used for OrbitControls pan/zoom in Dollhouse & Building modes)
  if (e.pointerType === 'mouse' && e.button !== 0) return;

  if (lookPointerId !== null) return;
  lookPointerId = e.pointerId;
  dragMoved = 0;
  downX = lastX = e.clientX;
  downY = lastY = e.clientY;
  downTime = performance.now();
  // Only capture pointer in walk mode so OrbitControls retains native pointer control in Dollhouse/Building
  if (mode === 'walk') {
    canvas.setPointerCapture(e.pointerId);
  }
});

window.addEventListener('pointermove', (e) => {
  if (mode === 'cad' || isPointerLocked) return;
  if (e.pointerId === lookPointerId) {
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    // Track drag distance in ALL modes so orbiting/panning in Dollhouse 3D never fires a click!
    dragMoved += Math.abs(dx) + Math.abs(dy);
    if (mode === 'walk') {
      player.glide = null;
      player.targetYaw += dx * 0.0044;
      player.targetPitch = Math.max(-1.05, Math.min(1.05, player.targetPitch + dy * 0.0038));
    }
  } else if (lookPointerId === null && mode === 'walk' && !measureActive && e.pointerType === 'mouse' && e.target === canvas) {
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

function handleLookEnd(e) {
  activePointers.delete(e.pointerId);
  if (e.pointerId !== lookPointerId) return;
  const totalDist = Math.hypot(e.clientX - downX, e.clientY - downY);
  const elapsed = performance.now() - downTime;
  const wasClick = dragMoved < 6 && totalDist < 6 && elapsed < 350;
  lookPointerId = null;
  if (!wasClick || e.target !== canvas || mode === 'cad' || mode === 'building' || isPointerLocked) return;

  setPointerFromEvent(e);
  raycaster.setFromCamera(pointerNDC, camera);

  if (measureActive) {
    const hits = raycaster.intersectObjects(arch.archGroup.children, true);
    if (hits.length > 0) addMeasurePoint(hits[0].point);
    return;
  }

  if (mode === 'walk') {
    const doorMeshes = arch.interactiveDoors.map((d) => d.leaf);
    const doorHits = raycaster.intersectObjects(doorMeshes, false);
    if (doorHits.length > 0 && doorHits[0].distance < 6.0) {
      const id = doorHits[0].object.userData.doorId;
      const door = arch.interactiveDoors.find((d) => d.id === id);
      if (door) door.isOpen = !door.isOpen;
      return;
    }
  }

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
}

window.addEventListener('pointerup', handleLookEnd);
window.addEventListener('pointercancel', (e) => {
  activePointers.delete(e.pointerId);
  if (e.pointerId === lookPointerId) lookPointerId = null;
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

// --- Mobile Touch Virtual Walking Thumbstick (supports simultaneous look + walk!) ---
const joystickEl = document.getElementById('touch-joystick');
const joystickKnob = document.getElementById('joystick-knob');
const joy = { pointerId: null, x: 0, y: 0, cx: 0, cy: 0, maxR: 34 };

if (joystickEl) {
  joystickEl.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    const rect = joystickEl.querySelector('.joystick-ring').getBoundingClientRect();
    joy.pointerId = e.pointerId;
    joy.cx = rect.left + rect.width / 2;
    joy.cy = rect.top + rect.height / 2;
    joystickEl.setPointerCapture(e.pointerId);
    updateJoystick(e.clientX, e.clientY);
  });
  joystickEl.addEventListener('pointermove', (e) => {
    if (e.pointerId !== joy.pointerId) return;
    e.stopPropagation();
    updateJoystick(e.clientX, e.clientY);
  });
  const resetJoy = (e) => {
    if (e.pointerId !== joy.pointerId) return;
    joy.pointerId = null;
    joy.x = 0;
    joy.y = 0;
    joystickKnob.style.transform = 'translate(0px, 0px)';
  };
  joystickEl.addEventListener('pointerup', resetJoy);
  joystickEl.addEventListener('pointercancel', resetJoy);
}

function updateJoystick(px, py) {
  let dx = px - joy.cx;
  let dy = py - joy.cy;
  const dist = Math.hypot(dx, dy);
  if (dist > joy.maxR) {
    dx = (dx / dist) * joy.maxR;
    dy = (dy / dist) * joy.maxR;
  }
  joy.x = dx / joy.maxR;   // strafe (-1..1)
  joy.y = -dy / joy.maxR;  // forward (-1..1)
  player.glide = null;
  joystickKnob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
}

// --- Mobile Collapsible Tools Drawer ---
const btnMobileTools = document.getElementById('btn-mobile-tools');
const toolsPanel = document.getElementById('tools-panel');
function closeMobileTools() {
  if (!toolsPanel) return;
  toolsPanel.classList.remove('mobile-open');
  btnMobileTools?.setAttribute('aria-expanded', 'false');
}
if (btnMobileTools && toolsPanel) {
  btnMobileTools.addEventListener('click', () => {
    const open = toolsPanel.classList.toggle('mobile-open');
    btnMobileTools.setAttribute('aria-expanded', String(open));
  });
}

// --- Mode Switching ---
const canvasWrap = document.getElementById('canvas-wrap');
const cadView = document.getElementById('cad-view');
const btnWalk = document.getElementById('btn-mode-walk');
const btnDollhouse = document.getElementById('btn-mode-dollhouse');
const btnBuilding = document.getElementById('btn-mode-building');
const btnCad = document.getElementById('btn-mode-cad');
const controlsHint = document.getElementById('controls-hint');

function setMode(nextMode) {
  mode = nextMode;
  closeMobileTools();
  if (mode !== 'walk' && document.pointerLockElement === canvas) {
    document.exitPointerLock?.();
  }
  btnWalk.classList.toggle('active', mode === 'walk');
  btnDollhouse.classList.toggle('active', mode === 'dollhouse');
  btnBuilding?.classList.toggle('active', mode === 'building');
  btnCad.classList.toggle('active', mode === 'cad');
  btnWalk.setAttribute('aria-pressed', String(mode === 'walk'));
  btnDollhouse.setAttribute('aria-pressed', String(mode === 'dollhouse'));
  btnBuilding?.setAttribute('aria-pressed', String(mode === 'building'));
  btnCad.setAttribute('aria-pressed', String(mode === 'cad'));

  cadView.classList.toggle('hidden', mode !== 'cad');
  canvasWrap.classList.toggle('hidden', mode === 'cad');
  if (joystickEl) joystickEl.classList.toggle('hidden', mode !== 'walk');

  if (mode === 'walk') {
    arch.ceilingGroup.visible = true;
    shell.buildingGroup.visible = true;
    orbitControls.enabled = false;
    applyFirstPersonCamera();
    controlsHint.innerHTML = '<span><strong>מסך מלא FPS (F)</strong> מבט חופשי בעכבר</span><span>•</span><span><strong>WASD / חיצים</strong> הליכה</span><span>•</span><span><strong>לחיצה על הרצפה</strong> מעבר חלק</span><span>•</span><span><strong>לחיצה על דלת</strong> פתיחה/סגירה</span>';
  } else if (mode === 'dollhouse') {
    arch.ceilingGroup.visible = false;
    shell.buildingGroup.visible = false;
    floorMarker.visible = false;
    player.glide = null;
    orbitControls.minDistance = 4.5;
    orbitControls.maxDistance = 28;
    orbitControls.maxPolarAngle = Math.PI * 0.46;
    camera.position.set(1.2, 13.5, 16.5);
    orbitControls.target.set(6.2, 0.5, 5.8);
    orbitControls.enabled = true;
    orbitControls.update();
    controlsHint.innerHTML = '<span><strong>גרירה</strong> סיבוב 360°</span><span>•</span><span><strong>גלגלת</strong> זום</span><span>•</span><span><strong>לחיצה על חדר</strong> כניסה לסיור רגלי</span>';
  } else if (mode === 'building') {
    arch.ceilingGroup.visible = true;
    shell.buildingGroup.visible = true;
    floorMarker.visible = false;
    player.glide = null;
    orbitControls.minDistance = 8.0;
    orbitControls.maxDistance = 68;
    orbitControls.maxPolarAngle = Math.PI * 0.56;
    // Iconic 3/4 West-North architectural hero angle showcasing David Elazar 5 & Apt 17 on Floor 4!
    camera.position.set(-22.5, 4.2, -7.5);
    orbitControls.target.set(6.5, 0.6, 10.5);
    orbitControls.enabled = true;
    orbitControls.update();
    controlsHint.innerHTML = '<span><strong>דוד אלעזר 5 (7 קומות • ארכוד אדריכלים)</strong></span><span>•</span><span><strong>דירה 17 בקומה 4 (‎+13.80 מ׳)</strong></span><span>•</span><span><strong>גרירה</strong> סיבוב 360° וזום</span>';
  }
}

btnWalk.addEventListener('click', () => setMode('walk'));
btnDollhouse.addEventListener('click', () => setMode('dollhouse'));
btnBuilding?.addEventListener('click', () => setMode('building'));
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
  closeMobileTools();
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

// --- Interactive 3D Layout Options Switcher (Master Opt 1 & 2, Public Opt B & D) ---
let masterLayout = 'default';
let livingLayout = 'default';

const MASTER_NOTES = {
  default: 'תוכנית קבלן: מיטה בצפון, מעבר 85 ס״מ, ארון 210 ס״מ, רחצה 252×148 ס״מ.',
  opt1: '0 הזזת קירות • מיטה מערבית • מעבר 119 ס״מ • ארון מזרחי 287 ס״מ עם נישת TV + ארון מבואה 132 ס״מ.',
  opt2: 'הזזת קיר רחצה 14 ס״מ דרומה (חדר 387×301, רחצה 252×134) • שידות רחבות ~60 ס״מ • ארון 301 ס״מ + נישת TV.',
};

const LIVING_NOTES = {
  default: 'תוכנית קבלן: סלון 348 ס״מ + אי 104 ס״מ • מעבר מטבח 75 ס״מ, ומאחורי הספה רק ~35 ס״מ כשיושבים על הכיסאות.',
  optB: 'סלון מלא 323 ס״מ • מעבר 95 ס״מ נקי מאחורי הספה (0 כיסאות) • אי 215×90 ס״מ • מעברי מטבח 125 / 107 ס״מ וכיור מול החלון.',
  optD: 'סלון מלא 323 ס״מ • מעבר 95 ס״מ נקי מאחורי הספה (0 כיסאות) • חצי־אי 343×90 ס״מ • מעבר מטבח 107 ס״מ וכניסה פתוחה 295 ס״מ.',
};

const layoutPanel = document.getElementById('layout-panel');
const btnLayouts = document.getElementById('btn-layouts');
const btnLayoutsMobile = document.getElementById('btn-layouts-mobile');
const btnLayoutClose = document.getElementById('btn-layout-close');
const layoutMasterNote = document.getElementById('layout-master-note');
const layoutLivingNote = document.getElementById('layout-living-note');
const masterPills = [...document.querySelectorAll('[data-master]')];
const livingPills = [...document.querySelectorAll('[data-living]')];

function setLayoutPanelOpen(open) {
  if (!layoutPanel) return;
  if (open && mode === 'cad') setMode('walk');
  layoutPanel.classList.toggle('hidden', !open);
  btnLayouts?.setAttribute('aria-expanded', String(open));
  btnLayoutsMobile?.setAttribute('aria-expanded', String(open));
  if (open) closeMobileTools();
}

function toggleLayoutPanel() {
  setLayoutPanelOpen(layoutPanel?.classList.contains('hidden'));
}

btnLayouts?.addEventListener('click', toggleLayoutPanel);
btnLayoutsMobile?.addEventListener('click', toggleLayoutPanel);
btnLayoutClose?.addEventListener('click', () => setLayoutPanelOpen(false));

function syncLayoutBadges() {
  const curRoom = detectCurrentRoom(player.x, player.z);
  if (curRoom) {
    badgeName.textContent = curRoom.name_he;
    badgeDim.textContent = `${getRoomDimLabel(curRoom)} ס"מ`;
  }
  drawMinimap();
}

function applyMasterLayout(id) {
  if (!MASTER_NOTES[id]) return;
  masterLayout = id;
  furn.setMasterLayout(id);
  arch.setMasterBathShift(id === 'opt2' ? 0.14 : 0);
  env.updateLayoutLights(masterLayout, livingLayout);
  masterPills.forEach((p) => {
    const active = p.dataset.master === id;
    p.classList.toggle('active', active);
    p.setAttribute('aria-pressed', String(active));
  });
  if (layoutMasterNote) layoutMasterNote.textContent = MASTER_NOTES[id];
  syncLayoutBadges();
  renderFrame();
}

function applyLivingLayout(id) {
  if (!LIVING_NOTES[id]) return;
  livingLayout = id;
  furn.setLivingKitchenLayout(id);
  env.updateLayoutLights(masterLayout, livingLayout);
  livingPills.forEach((p) => {
    const active = p.dataset.living === id;
    p.classList.toggle('active', active);
    p.setAttribute('aria-pressed', String(active));
  });
  if (layoutLivingNote) layoutLivingNote.textContent = LIVING_NOTES[id];
  syncLayoutBadges();
  renderFrame();
}

masterPills.forEach((p) => p.addEventListener('click', () => applyMasterLayout(p.dataset.master)));
livingPills.forEach((p) => p.addEventListener('click', () => applyLivingLayout(p.dataset.living)));

document.querySelectorAll('[data-jump]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = ROOM_VIEWS.find((v) => v.id === btn.dataset.jump);
    if (target) flyToView(target);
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

function getRoomDimLabel(room) {
  if (masterLayout === 'opt2') {
    if (room.id === 'master_bedroom') return '387 / 301';
    if (room.id === 'master_bath') return '252 / 134';
  }
  return room.dim_label;
}

function detectCurrentRoom(px, pz) {
  const cx = px / S, cy = pz / S;
  const shiftCm = masterLayout === 'opt2' ? 14 : 0;
  for (const r of planData.rooms) {
    let ry = r.y, rh = r.h;
    if (shiftCm && r.id === 'master_bedroom') rh += shiftCm;
    if (shiftCm && r.id === 'master_bath') { ry += shiftCm; rh -= shiftCm; }
    if (cx >= r.x && cx <= r.x + r.w && cy >= ry && cy <= ry + rh) return r;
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
const MM_SCALE = 0.122;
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
  const shiftCm = masterLayout === 'opt2' ? 14 : 0;
  for (const r of planData.rooms) {
    let ry = r.y, rh = r.h;
    if (shiftCm && r.id === 'master_bedroom') rh += shiftCm;
    if (shiftCm && r.id === 'master_bath') { ry += shiftCm; rh -= shiftCm; }
    const [rx, ryy] = planToMini(r.x, ry);
    mctx.fillStyle = r.floor_type === 'deck' ? '#3d3326' : (r.floor_type === 'wet_tile' ? '#2c373d' : '#2a2824');
    mctx.fillRect(rx, ryy, r.w * MM_SCALE, rh * MM_SCALE);
    if (r.extra_rect) {
      const [ex, ey] = planToMini(r.extra_rect.x, r.extra_rect.y);
      mctx.fillRect(ex, ey, r.extra_rect.w * MM_SCALE, r.extra_rect.h * MM_SCALE);
    }
  }
  for (const w of planData.walls) {
    let wy1 = w.y1, wy2 = w.y2;
    if (shiftCm && (w.id === 'int_master_bath_n' || w.id === 'int_master_bath_e1')) {
      wy1 += shiftCm;
      wy2 += shiftCm;
    } else if (shiftCm && w.id === 'int_master_bath_e2') {
      wy1 += shiftCm;
    }
    const [wx, wy] = planToMini(w.x1, wy1);
    mctx.fillStyle = w.type === 'mamad' ? '#c8a265' : (w.type === 'exterior' ? '#dcd4c6' : '#8d8578');
    mctx.fillRect(wx, wy, Math.max(1.4, (w.x2 - w.x1) * MM_SCALE), Math.max(1.4, (wy2 - wy1) * MM_SCALE));
  }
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

// --- 2D CAD Blueprint Pan & 2-Finger Pinch-to-Zoom + SVG Download ---
const cadHolder = document.getElementById('cad-svg-holder');
const cadStage = document.getElementById('cad-pan-stage');
cadHolder.innerHTML = blueprintSvgRaw;

let cadZoom = 1, cadPanX = 0, cadPanY = 0;
const cadPointers = new Map();
let pinchStartDist = 0;
let pinchStartZoom = 1;

function updateCadTransform() {
  cadHolder.style.transform = `translate(${cadPanX}px, ${cadPanY}px) scale(${cadZoom})`;
}
document.getElementById('btn-cad-zoom-in').addEventListener('click', () => { cadZoom = Math.min(4.0, cadZoom * 1.25); updateCadTransform(); });
document.getElementById('btn-cad-zoom-out').addEventListener('click', () => { cadZoom = Math.max(0.6, cadZoom / 1.25); updateCadTransform(); });
document.getElementById('btn-cad-reset').addEventListener('click', () => { cadZoom = 1; cadPanX = 0; cadPanY = 0; updateCadTransform(); });

cadStage.addEventListener('pointerdown', (e) => {
  cadStage.setPointerCapture(e.pointerId);
  cadPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (cadPointers.size === 2) {
    const [p1, p2] = [...cadPointers.values()];
    pinchStartDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    pinchStartZoom = cadZoom;
  }
});

cadStage.addEventListener('pointermove', (e) => {
  if (!cadPointers.has(e.pointerId)) return;
  const prev = cadPointers.get(e.pointerId);
  const dx = e.clientX - prev.x;
  const dy = e.clientY - prev.y;
  cadPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (cadPointers.size === 1) {
    cadPanX += dx;
    cadPanY += dy;
    updateCadTransform();
  } else if (cadPointers.size === 2 && pinchStartDist > 0) {
    const [p1, p2] = [...cadPointers.values()];
    const curDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    cadZoom = Math.max(0.6, Math.min(4.2, pinchStartZoom * (curDist / pinchStartDist)));
    updateCadTransform();
  }
});

function releaseCadPointer(e) {
  cadPointers.delete(e.pointerId);
  if (cadPointers.size < 2) pinchStartDist = 0;
}
cadStage.addEventListener('pointerup', releaseCadPointer);
cadStage.addEventListener('pointercancel', releaseCadPointer);

cadStage.addEventListener('wheel', (e) => {
  e.preventDefault();
  cadZoom = Math.max(0.6, Math.min(4.2, cadZoom * (e.deltaY < 0 ? 1.12 : 0.89)));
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
  ['אדריכלות בניין וחזיתות (היתר)', planData.specification.facade],
  ['הדירה והגמרים', planData.specification.apartment],
  ['מטבח סמל / אביבי', planData.specification.kitchen],
  ['חדרי רחצה וכלים סניטריים', planData.specification.bathrooms],
  ['אלומיניום וזיגוג', planData.specification.aluminum],
  ['מרפסת שמש (20 מ"ר • 288×685 ס"מ)', planData.specification.balcony],
];
specBody.innerHTML = specSections.map(([title, items]) => `
  <section class="spec-card">
    <h3>${title}</h3>
    <ul>${items.map((it) => `<li>${it}</li>`).join('')}</ul>
  </section>
`).join('');

document.getElementById('btn-spec').addEventListener('click', () => specDialog.showModal());
document.getElementById('btn-spec-mobile')?.addEventListener('click', () => {
  closeMobileTools();
  specDialog.showModal();
});

// --- Cinema / Photo Mode ---
const btnPhoto = document.getElementById('btn-photo');
const btnExitPhoto = document.getElementById('btn-exit-photo');
function setPhotoMode(on) {
  document.body.classList.toggle('photo-mode', on);
  btnPhoto.setAttribute('aria-pressed', String(on));
  btnExitPhoto.classList.toggle('hidden', !on);
  if (on) closeMobileTools();
}
btnPhoto.addEventListener('click', () => setPhotoMode(!document.body.classList.contains('photo-mode')));
btnExitPhoto.addEventListener('click', () => setPhotoMode(false));

// --- Resize Handler (with dynamic portrait FOV adaptation) ---
window.addEventListener('resize', () => {
  const aspect = window.innerWidth / window.innerHeight;
  camera.aspect = aspect;
  camera.fov = computeFov(aspect);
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
    syncLayoutBadges();
    renderFrame();
  },
  setPose(x, z, yaw, pitch = -0.10) {
    setMode('walk');
    player.glide = null;
    player.x = x;
    player.z = z;
    player.yaw = player.targetYaw = yaw;
    player.pitch = player.targetPitch = pitch;
    applyFirstPersonCamera();
    syncLayoutBadges();
    renderFrame();
  },
  setMasterLayout(id) { applyMasterLayout(id); },
  setLivingLayout(id) { applyLivingLayout(id); },
  setLayoutPanelOpen(open) { setLayoutPanelOpen(!!open); },
  setMode(m) {
    setMode(m);
    if (m === 'dollhouse' || m === 'building') {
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

  if (arch.fanBlades) arch.fanBlades.rotation.y += dt * 1.15;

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
      player.yaw += (player.targetYaw - player.yaw) * Math.min(1, dt * 16);
      player.pitch += (player.targetPitch - player.pitch) * Math.min(1, dt * 16);

      // Combined Keyboard WASD/Arrows + Mobile Touch Joystick movement
      const speed = (keys.has('ShiftLeft') || keys.has('ShiftRight')) ? 3.8 : 2.35;
      let fwd = joy.y;
      let strafe = joy.x;
      if (keys.has('KeyW') || keys.has('ArrowUp')) fwd += 1;
      if (keys.has('KeyS') || keys.has('ArrowDown')) fwd -= 1;
      if (keys.has('KeyD') || keys.has('ArrowRight')) strafe += 1;
      if (keys.has('KeyA') || keys.has('ArrowLeft')) strafe -= 1;

      const len = Math.hypot(fwd, strafe);
      if (len > 0.04) {
        const scale = len > 1 ? 1 / len : 1;
        fwd *= scale;
        strafe *= scale;
        const sinY = Math.sin(player.yaw), cosY = Math.cos(player.yaw);
        const dx = (-sinY * fwd + cosY * strafe) * speed * dt;
        const dz = (-cosY * fwd - sinY * strafe) * speed * dt;
        if (!collides(player.x + dx, player.z)) player.x += dx;
        if (!collides(player.x, player.z + dz)) player.z += dz;
      }
    }
    applyFirstPersonCamera();
  } else if (mode === 'dollhouse' || mode === 'building') {
    orbitControls.update();
  }

  const curRoom = detectCurrentRoom(player.x, player.z);
  if (curRoom) {
    badgeName.textContent = curRoom.name_he;
    badgeDim.textContent = `${getRoomDimLabel(curRoom)} ס"מ`;
  }
  drawMinimap();

  if (mode !== 'cad') {
    renderFrame();
  }
}

animate();
