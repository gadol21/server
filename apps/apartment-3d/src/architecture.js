import * as THREE from 'three';

const S = 0.01; // cm -> meters
const H = 3.0;  // 300 cm high ceilings per specification

/**
 * Builds the exact 1:1 metric 3D architecture from apartment_plan.json:
 * - Room floors (100x100 porcelain, wet anti-slip tiles, balcony wood-look deck)
 * - Structural exterior, interior, and reinforced concrete Mamad walls with baseboards
 * - Windows with sills, headers, electric shutter boxes, slim black aluminum frames & glazing
 * - Massive 3.2m Living-to-Balcony sliding Vitrine (open passage to walk onto balcony!)
 * - Interactive hinged doors (Rab-Bariach entrance, Pandoor interior with wide frames, Mamad steel door)
 * - Ceiling slab, dropped gypsum A/C soffit with linear slot diffusers, recessed LED downlights
 * - Balcony glass balustrade, overhead slab, gently spinning ceiling fan + water/gas points
 */
export function buildArchitecture(scene, plan, mats) {
  const archGroup = new THREE.Group();
  archGroup.name = 'architecture';
  scene.add(archGroup);

  const ceilingGroup = new THREE.Group();
  ceilingGroup.name = 'ceilings';
  scene.add(ceilingGroup);

  const walkableMeshes = [];
  const colliders = []; // { minX, maxX, minZ, maxZ }
  const interactiveDoors = []; // { pivot, closedAngle, openAngle, isOpen, currentAngle, label }

  function addBox(w, h, d, x, y, z, mat, parent = archGroup, cast = true, recv = true) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = cast;
    mesh.receiveShadow = recv;
    parent.add(mesh);
    return mesh;
  }

  // 1. Exact L-Shaped Structural Base Slabs matching the building footprint (clean in Dollhouse 3D!)
  const bSlab = plan.balcony_railing;
  addBox(12.26, 0.24, 4.89, 6.13, -0.13, 2.445, mats.wallExterior, archGroup, false, true);
  // Living + Kitchen + Entry slab (X: 1.70..8.97, Z: 4.89..11.79)
  addBox(7.27, 0.24, 6.90, 5.335, -0.13, 8.34, mats.wallExterior, archGroup, false, true);
  // Balcony cantilevered slab (288 x 685 cm per permit, stepped -4cm below interior)
  addBox(bSlab.w * S, 0.26, bSlab.h * S, (bSlab.x + bSlab.w / 2) * S, -0.17, (bSlab.y + bSlab.h / 2) * S, mats.alumFasciaDark, archGroup, true, true);
  addBox(3.47, 0.24, 4.46, 12.125, -0.13, 6.37, mats.wallExterior, archGroup, false, true);

  // 2. Room Floors (1:1 exact polygons from plan with official permit floor level offsets)
  for (const r of plan.rooms) {
    const rw = r.w * S, rh = r.h * S;
    const cx = (r.x + r.w / 2) * S;
    const cz = (r.y + r.h / 2) * S;
    let fMat;
    if (r.floor_type === 'porcelain') fMat = mats.makePorcelainFloor(rw, rh);
    else if (r.floor_type === 'wet_tile') fMat = mats.makeWetFloor(rw, rh);
    else if (r.floor_type === 'deck') fMat = mats.makeDeckFloor(rw, rh);
    else fMat = mats.makeWetFloor(rw, rh);

    // Permit elevations: interior +13.80 (0.00), wet rooms -0.01, balcony -0.04, sunken laundry -0.50 (+13.30)
    let floorY = 0.002;
    if (r.floor_type === 'deck') floorY = -0.038;
    else if (r.floor_type === 'wet_tile') floorY = -0.006;
    else if (r.floor_type === 'laundry_tile') floorY = -0.42;

    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(rw, rh), fMat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(cx, floorY, cz);
    mesh.receiveShadow = true;
    mesh.userData = { walkable: r.floor_type !== 'laundry_tile', roomId: r.id, roomName: r.name_he };
    archGroup.add(mesh);
    if (r.floor_type !== 'laundry_tile') walkableMeshes.push(mesh);

    if (r.extra_rect) {
      const er = r.extra_rect;
      const ew = er.w * S, eh = er.h * S;
      const eMat = mats.makePorcelainFloor(ew, eh);
      const em = new THREE.Mesh(new THREE.PlaneGeometry(ew, eh), eMat);
      em.rotation.x = -Math.PI / 2;
      em.position.set((er.x + er.w / 2) * S, 0.002, (er.y + er.h / 2) * S);
      em.receiveShadow = true;
      em.userData = { walkable: true, roomId: r.id, roomName: r.name_he };
      archGroup.add(em);
      walkableMeshes.push(em);
    }
  }

  // Sunken Laundry Alcove (+13.30) AC Condenser Unit (מעבה מזגן במסתור כביסה)
  addBox(0.82, 0.72, 0.34, 8.62, -0.06, 0.62, mats.doorMamad, archGroup, true, true);
  const fanGrille = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.02, 20), mats.alumFasciaDark);
  fanGrille.rotation.x = Math.PI / 2;
  fanGrille.position.set(8.52, -0.04, 0.445);
  archGroup.add(fanGrille);

  // Interior transition floor strictly under apartment doorways (never covering balcony deck!)
  const bridgeFloor = new THREE.Mesh(
    new THREE.PlaneGeometry(7.05, 11.4),
    mats.makePorcelainFloor(7.05, 11.4)
  );
  bridgeFloor.rotation.x = -Math.PI / 2;
  bridgeFloor.position.set(5.45, -0.008, 5.85);
  bridgeFloor.receiveShadow = true;
  bridgeFloor.userData = { walkable: true, roomId: 'apartment' };
  archGroup.add(bridgeFloor);
  walkableMeshes.push(bridgeFloor);

  // Dynamic Master Bath north-wall shift support (for Master Bedroom Option 2: +14cm wider nightstands!)
  const masterBathShiftGroup = new THREE.Group();
  masterBathShiftGroup.name = 'master_bath_shift_group';
  archGroup.add(masterBathShiftGroup);

  const masterFloorExt = new THREE.Mesh(
    new THREE.PlaneGeometry(2.54, 0.20),
    mats.makePorcelainFloor(2.54, 0.20)
  );
  masterFloorExt.rotation.x = -Math.PI / 2;
  masterFloorExt.position.set(1.48, 0.0025, 3.18);
  masterFloorExt.receiveShadow = true;
  masterFloorExt.visible = false;
  masterFloorExt.userData = { walkable: true, roomId: 'master_bedroom', roomName: 'חדר שינה הורים' };
  archGroup.add(masterFloorExt);
  walkableMeshes.push(masterFloorExt);

  const masterBathE2Std = new THREE.Group();
  const masterBathE2Slim = new THREE.Group();
  masterBathE2Slim.visible = false;
  archGroup.add(masterBathE2Std);
  archGroup.add(masterBathE2Slim);

  // 3. Solid Walls + Baseboards + Colliders
  let masterBathNCollider = null;
  let masterBathE1Collider = null;
  let masterBathE2Collider = null;
  for (const w of plan.walls) {
    const ww = (w.x2 - w.x1) * S;
    const wd = (w.y2 - w.y1) * S;
    const cx = ((w.x1 + w.x2) / 2) * S;
    const cz = ((w.y1 + w.y2) / 2) * S;
    const mat = w.type === 'mamad' ? mats.wallMamad : mats.wallInterior;

    let parent = archGroup;
    if (w.id === 'int_master_bath_n' || w.id === 'int_master_bath_e1') {
      parent = masterBathShiftGroup;
    } else if (w.id === 'int_master_bath_e2') {
      parent = masterBathE2Std;
    }

    addBox(ww, H, wd, cx, H / 2, cz, mat, parent);

    // Subtle 8cm porcelain baseboard wrap around interior partitions & inner faces
    if (w.type === 'interior' || w.type === 'mamad' || w.type === 'exterior') {
      addBox(ww + 0.012, 0.08, wd + 0.012, cx, 0.04, cz, mats.baseboard, parent, false, true);
    }

    const col = {
      id: w.id,
      minX: w.x1 * S,
      maxX: w.x2 * S,
      minZ: w.y1 * S,
      maxZ: w.y2 * S,
    };
    if (w.id === 'int_master_bath_n') masterBathNCollider = col;
    if (w.id === 'int_master_bath_e1') masterBathE1Collider = col;
    if (w.id === 'int_master_bath_e2') masterBathE2Collider = col;
    colliders.push(col);
  }

  // Shorter south jamb for Master Bath Option 2 (Z: 4.26..4.67 so it never protrudes south of TV wall!)
  addBox(0.10, H, 0.41, 2.79, H / 2, 4.465, mats.wallInterior, masterBathE2Slim);
  addBox(0.112, 0.08, 0.422, 2.79, 0.04, 4.465, mats.baseboard, masterBathE2Slim, false, true);

  // Wet room limestone wall cladding lining inside Master Bath, Main Bath, Guest WC
  const wetLinings = [
    // Master Bath interior (X: 22..274, Y: 319..467; leave West wall open for frosted window!)
    [2.52, H, 0.014, 1.48, H / 2, 3.198, masterBathShiftGroup],
    [2.52, H, 0.014, 1.48, H / 2, 4.662, archGroup],
    // Main Bath interior (X: 704..924, Y: 137..372)
    [0.014, H, 2.35, 7.048, H / 2, 2.545, archGroup],
    [0.014, H, 1.75, 9.232, H / 2, 2.845, archGroup],
    [2.20, H, 0.014, 8.14, H / 2, 1.378, archGroup],
    // Guest WC interior (X: 934..1039, Y: 555..775)
    [1.05, H, 0.014, 9.865, H / 2, 5.558, archGroup],
    [1.05, H, 0.014, 9.865, H / 2, 7.742, archGroup],
    [0.014, H, 2.20, 10.382, H / 2, 6.65, archGroup],
  ];
  for (const [lw, lh, ld, lx, ly, lz, lParent] of wetLinings) {
    const wm = mats.makeBathWall(Math.max(lw, ld), lh);
    addBox(lw, lh, ld, lx, ly, lz, wm, lParent, false, true);
  }

  // Official Permit Exterior Cladding Skins (outer faces only — keeps interior warm plaster clean!)
  // 1) Natural White-Beige Ashlar Stone (אבן טבעית צוק בז' גוון לבן) on main perimeter piers
  const stoneCladdings = [
    // North facade piers (between windows)
    [1.15, H, 0.016, 0.575, H / 2, -0.008],
    [2.30, H, 0.016, 3.80, H / 2, -0.008],
    [0.89, H, 0.016, 6.695, H / 2, -0.008],
    [0.90, H, 0.016, 9.59, H / 2, -0.008],
    [0.92, H, 0.016, 11.80, H / 2, -0.008],
    // West facade of Master Suite (solid piers around Master & Master Bath windows)
    [0.016, H, 0.95, -0.008, H / 2, 0.475],
    [0.016, H, 1.10, -0.008, H / 2, 2.90],
    [0.016, H, 0.64, -0.008, H / 2, 4.57],
    // South wall of Master Bath facing directly onto the North end of Balcony!
    [1.92, H, 0.018, 0.96, H / 2, 4.899],
    // East facade of East Bedroom & Mamad
    [0.016, H, 3.92, 12.268, H / 2, 2.18],
    [0.016, H, 4.21, 13.868, H / 2, 6.495],
  ];
  for (const [sw, sh, sd, sx, sy, sz] of stoneCladdings) {
    const sm = mats.makeStoneFacade(Math.max(sw, sd), sh);
    addBox(sw, sh, sd, sx, sy, sz, sm, archGroup, false, true);
  }

  // 2) Light Anodized Aluminum Cladding (RAL 9018) inside the recessed West Balcony bay!
  const alumRecessCladdings = [
    [0.016, H, 0.26, 1.692, H / 2, 5.02],   // North pier beside vitrine
    [0.016, H, 1.60, 1.692, H / 2, 9.15],   // Solid pier between vitrine & kitchen window
    [0.016, H, 0.84, 1.692, H / 2, 11.37],  // South pier beside kitchen window
    [0.016, 0.55, 3.20, 1.692, 2.725, 6.75], // Header fascia above 3.2m vitrine
    [0.016, 0.95, 1.00, 1.692, 0.475, 10.45], // Sill panel below kitchen window
    [0.016, 0.80, 1.00, 1.692, 2.60, 10.45],  // Header panel above kitchen window
  ];
  for (const [aw, ah, ad, ax, ay, az] of alumRecessCladdings) {
    addBox(aw, ah, ad, ax, ay, az, mats.anodizedAlumLight, archGroup, false, true);
  }

  // 4. Windows, Electric Rolling Shutter Boxes & Sliding Vitrine (Klil Onyx Black 66)
  for (const win of plan.windows) {
    const ww = (win.x2 - win.x1) * S;
    const wd = (win.y2 - win.y1) * S;
    const cx = ((win.x1 + win.x2) / 2) * S;
    const cz = ((win.y1 + win.y2) / 2) * S;
    const sill = win.sill_cm * S;
    const head = win.head_cm * S;
    const openH = head - sill;
    const horiz = ww >= wd;

    // Sill wall below window (stone exterior on North/West master, interior plaster inside)
    if (sill > 0.02) {
      addBox(ww, sill, wd, cx, sill / 2, cz, mats.wallInterior);
      if (win.y1 === 0) {
        addBox(ww, sill, 0.016, cx, sill / 2, -0.008, mats.makeStoneFacade(ww, sill), archGroup, false, true);
      } else if (win.x1 === 0) {
        addBox(0.016, sill, wd, -0.008, sill / 2, cz, mats.makeStoneFacade(wd, sill), archGroup, false, true);
      }
      // Marble/aluminum windowsill ledge
      addBox(ww + (horiz ? 0 : 0.04), 0.03, wd + (horiz ? 0.04 : 0), cx, sill + 0.015, cz, mats.marbleQuartz, archGroup, false, true);
    }

    // Lintel / header wall above window (houses recessed electric rolling shutter box)
    if (H - head > 0.02) {
      addBox(ww, H - head, wd, cx, head + (H - head) / 2, cz, mats.wallInterior);
      if (win.y1 === 0) {
        addBox(ww, H - head, 0.016, cx, head + (H - head) / 2, -0.008, mats.makeStoneFacade(ww, H - head), archGroup, false, true);
      } else if (win.x1 === 0) {
        addBox(0.016, H - head, wd, -0.008, head + (H - head) / 2, cz, mats.makeStoneFacade(wd, H - head), archGroup, false, true);
      }
    }

    const frameMat = win.mamad ? mats.doorMamad : mats.klilOnyx;
    const glassMat = win.frosted ? mats.glassFrosted : mats.glassClear;
    const ft = 0.045; // sleek slim Klil Onyx Black 66 aluminum profile

    if (win.louver) {
      // Alukal RAL 9017 Dark Charcoal Aluminum Louvers (מסתור כביסה אלוקל RAL 9017)
      const numSlats = 24;
      for (let i = 0; i < numSlats; i++) {
        const sy = -0.18 + (i / numSlats) * (openH + 0.14);
        const slat = new THREE.Mesh(new THREE.BoxGeometry(ww - 0.06, 0.022, 0.11), mats.alumFasciaDark);
        slat.position.set(cx, sy, cz);
        slat.rotation.x = 0.38;
        archGroup.add(slat);
      }
      // Perimeter dark louver frame
      addBox(0.045, openH + 0.22, 0.14, win.x1 * S + 0.02, openH / 2 - 0.1, cz, mats.alumFasciaDark, archGroup, false, true);
      addBox(0.045, openH + 0.22, 0.14, win.x2 * S - 0.02, openH / 2 - 0.1, cz, mats.alumFasciaDark, archGroup, false, true);
      colliders.push({ minX: win.x1 * S, maxX: win.x2 * S, minZ: win.y1 * S, maxZ: win.y2 * S });
    } else if (win.vitrine) {
      // 3.20m Triplex Sliding Glass Vitrine (ויטרינה למרפסת) — south half OPEN so user walks onto balcony!
      // Outer aluminum frame
      addBox(wd < ww ? ww : 0.16, ft, wd < ww ? 0.16 : wd, cx, head - ft / 2, cz, frameMat);
      addBox(0.16, 0.02, wd, cx, 0.01, cz, frameMat);
      addBox(0.16, openH, ft, cx, sill + openH / 2, win.y1 * S + ft / 2, frameMat);
      addBox(0.16, openH, ft, cx, sill + openH / 2, win.y2 * S - ft / 2, frameMat);

      // Fixed North glass panel (Y: 515..675 -> 1.60m)
      const panelLen = wd * 0.52;
      const fixedZ = win.y1 * S + panelLen / 2;
      addBox(0.05, openH - 0.04, ft, cx - 0.03, sill + openH / 2, win.y1 * S + panelLen, frameMat);
      addBox(0.018, openH - 0.08, panelLen - 0.05, cx - 0.03, sill + openH / 2, fixedZ, glassMat, archGroup, false, false);

      // Sliding panel slid North behind fixed panel (leaving 1.48m WIDE open walk-through onto balcony!)
      const slideZ = win.y1 * S + panelLen * 0.54;
      addBox(0.05, openH - 0.04, ft, cx + 0.035, sill + openH / 2, slideZ + panelLen / 2, frameMat);
      addBox(0.05, openH - 0.04, ft, cx + 0.035, sill + openH / 2, slideZ - panelLen / 2, frameMat);
      addBox(0.018, openH - 0.08, panelLen - 0.05, cx + 0.035, sill + openH / 2, slideZ, glassMat, archGroup, false, false);
      // Tall brushed handle on sliding door edge
      addBox(0.03, 0.45, 0.025, cx + 0.06, 1.15, slideZ + panelLen / 2 - 0.08, mats.aluminumDark);

      // Collide ONLY with the closed North glass section so South half is freely walkable!
      colliders.push({
        minX: win.x1 * S,
        maxX: win.x2 * S,
        minZ: win.y1 * S,
        maxZ: win.y1 * S + panelLen + 0.04,
      });
    } else {
      // Standard / Mamad window with outer frame, center mullion & glazing
      if (horiz) {
        addBox(ww, ft, 0.08, cx, sill + ft / 2, cz, frameMat);
        addBox(ww, ft, 0.08, cx, head - ft / 2, cz, frameMat);
        addBox(ft, openH, 0.08, win.x1 * S + ft / 2, sill + openH / 2, cz, frameMat);
        addBox(ft, openH, 0.08, win.x2 * S - ft / 2, sill + openH / 2, cz, frameMat);
        if (ww > 1.1) addBox(ft * 0.8, openH, 0.07, cx, sill + openH / 2, cz, frameMat);
        addBox(ww - ft * 2, openH - ft * 2, 0.018, cx, sill + openH / 2, cz, glassMat, archGroup, false, false);
      } else {
        addBox(0.08, ft, wd, cx, sill + ft / 2, cz, frameMat);
        addBox(0.08, ft, wd, cx, head - ft / 2, cz, frameMat);
        addBox(0.08, openH, ft, cx, sill + openH / 2, win.y1 * S + ft / 2, frameMat);
        addBox(0.08, openH, ft, cx, sill + openH / 2, win.y2 * S - ft / 2, frameMat);
        if (wd > 1.1) addBox(0.07, openH, ft * 0.8, cx, sill + openH / 2, cz, frameMat);
        addBox(0.018, openH - ft * 2, wd - ft * 2, cx, sill + openH / 2, cz, glassMat, archGroup, false, false);
      }
      colliders.push({ minX: win.x1 * S, maxX: win.x2 * S, minZ: win.y1 * S, maxZ: win.y2 * S });
    }
  }

  // 5. Interactive Doors (with wall lintels above, wide Pandoor frames, lever handles)
  const doorOpenConfigs = {
    door_entrance:     { openDelta: -Math.PI * 0.45, startOpen: false, wallThick: 0.22 },
    door_master_suite: { openDelta: -Math.PI * 0.46, startOpen: true,  wallThick: 0.10 },
    door_master_bath:  { openDelta:  Math.PI * 0.46, startOpen: true,  wallThick: 0.10 },
    door_mid_bed:      { openDelta:  Math.PI * 0.46, startOpen: true,  wallThick: 0.10 },
    door_main_bath:    { openDelta:  Math.PI * 0.46, startOpen: true,  wallThick: 0.10 },
    door_east_bed:     { openDelta: -Math.PI * 0.46, startOpen: true,  wallThick: 0.10 },
    door_mamad:        { openDelta: -Math.PI * 0.46, startOpen: true,  wallThick: 0.25 },
    door_guest_wc:     { openDelta: -Math.PI * 0.46, startOpen: true,  wallThick: 0.10 },
  };

  for (const d of plan.doors) {
    const cfg = doorOpenConfigs[d.id];
    const doorParent = d.id === 'door_master_bath' ? masterBathShiftGroup : archGroup;
    const hx = d.hinge[0] * S, hz = d.hinge[1] * S;
    const lx = d.latch[0] * S, lz = d.latch[1] * S;
    const dw = Math.hypot(lx - hx, lz - hz);
    const dh = d.height * S;
    const mx = (hx + lx) / 2, mz = (hz + lz) / 2;
    const isHoriz = Math.abs(lx - hx) > Math.abs(lz - hz);

    // Lintel wall above doorway up to 3.00m ceiling
    if (isHoriz) {
      addBox(dw + 0.04, H - dh, cfg.wallThick, mx, dh + (H - dh) / 2, mz, mats.wallInterior, doorParent);
    } else {
      addBox(cfg.wallThick, H - dh, dw + 0.04, mx, dh + (H - dh) / 2, mz, mats.wallInterior, doorParent);
    }

    // Wide Pandoor / Rab-Bariach / Mamad door frame architraves
    const frameMat = d.type === 'entrance' ? mats.doorEntrance : (d.type === 'mamad' ? mats.doorMamad : mats.doorInterior);
    const frameThick = cfg.wallThick + 0.035;
    if (isHoriz) {
      addBox(dw + 0.14, 0.08, frameThick, mx, dh + 0.02, mz, frameMat, doorParent);
      addBox(0.06, dh, frameThick, Math.min(hx, lx) - 0.02, dh / 2, mz, frameMat, doorParent);
      addBox(0.06, dh, frameThick, Math.max(hx, lx) + 0.02, dh / 2, mz, frameMat, doorParent);
    } else {
      addBox(frameThick, 0.08, dw + 0.14, mx, dh + 0.02, mz, frameMat, doorParent);
      addBox(frameThick, dh, 0.06, mx, dh / 2, Math.min(hz, lz) - 0.02, frameMat, doorParent);
      addBox(frameThick, dh, 0.06, mx, dh / 2, Math.max(hz, lz) + 0.02, frameMat, doorParent);
    }

    // Hinged door leaf pivot at (hx, 0, hz)
    const pivot = new THREE.Group();
    pivot.position.set(hx, 0, hz);
    const closedAngle = Math.atan2(-(lz - hz), lx - hx);

    const leafThick = d.type === 'mamad' ? 0.065 : (d.type === 'entrance' ? 0.06 : 0.042);
    const leafMat = d.type === 'entrance' ? mats.doorEntrance : (d.type === 'mamad' ? mats.doorMamad : mats.doorInterior);
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(dw - 0.03, dh - 0.015, leafThick), leafMat);
    leaf.position.set(dw / 2, dh / 2, 0);
    leaf.castShadow = true;
    leaf.receiveShadow = true;
    leaf.userData = { doorId: d.id, doorLabel: d.label };
    pivot.add(leaf);

    // Designer handle (vertical bar for Rab-Bariach entrance, lever for Pandoor / Mamad)
    if (d.type === 'entrance') {
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 1.1, 12), mats.brushedBrass);
      bar.position.set(dw - 0.14, 1.15, leafThick / 2 + 0.04);
      pivot.add(bar);
      const bar2 = bar.clone();
      bar2.position.z = -(leafThick / 2 + 0.04);
      pivot.add(bar2);
    } else {
      const handleMat = d.type === 'mamad' ? mats.chrome : mats.aluminumDark;
      for (const side of [-1, 1]) {
        const lever = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.022, 0.022), handleMat);
        lever.position.set(dw - 0.12, 1.02, side * (leafThick / 2 + 0.035));
        pivot.add(lever);
      }
    }

    const openAngle = closedAngle + cfg.openDelta;
    const initAngle = cfg.startOpen ? openAngle : closedAngle;
    pivot.rotation.y = initAngle;
    doorParent.add(pivot);

    interactiveDoors.push({
      id: d.id,
      pivot,
      leaf,
      closedAngle,
      openAngle,
      isOpen: cfg.startOpen,
      currentAngle: initAngle,
      label: d.label,
    });
  }

  // 6. Sun Balcony RAL 9017 Vertical Picket Balustrade (H=105cm), Dark Fascia & Utility Points (מרפסת 20 מ"ר)
  const b = plan.balcony_railing;
  const bx1 = b.x * S, bx2 = (b.x + b.w) * S;
  const bz1 = b.y * S, bz2 = (b.y + b.h) * S;
  const deckY = -0.038;
  const railH = b.height_cm * S; // 1.05m per permit H=105.00cm
  const railTopY = deckY + railH;
  const coveredLen = (b.covered_len_cm || 408) * S; // 4.08m covered north zone per Floor 5 permit
  const sukkahSplitZ = bz1 + coveredLen;

  // Low waterproof concrete curb wrapped by RAL 9017 dark charcoal aluminum fascia band
  const curbH = 0.09;
  addBox(0.11, curbH, bz2 - bz1, bx1 + 0.055, deckY + curbH / 2, (bz1 + bz2) / 2, mats.alumFasciaDark);
  addBox(bx2 - bx1, curbH, 0.11, (bx1 + bx2) / 2, deckY + curbH / 2, bz2 - 0.055, mats.alumFasciaDark);
  // North-west overhang curb (x: -1.18..0.00 along z = 4.89, closing balcony past Master Bath pier!)
  if (bx1 < -0.02) {
    addBox(-bx1, curbH, 0.11, bx1 / 2, deckY + curbH / 2, bz1 + 0.055, mats.alumFasciaDark);
  }

  // Dark charcoal RAL 9017 top handrail + bottom rail (West, South, and NW return)
  const railBottomY = deckY + curbH + 0.05;
  addBox(0.055, 0.042, bz2 - bz1, bx1 + 0.055, railTopY, (bz1 + bz2) / 2, mats.alumFasciaDark);
  addBox(0.036, 0.028, bz2 - bz1, bx1 + 0.055, railBottomY, (bz1 + bz2) / 2, mats.alumFasciaDark);
  addBox(bx2 - bx1, 0.042, 0.055, (bx1 + bx2) / 2, railTopY, bz2 - 0.055, mats.alumFasciaDark);
  addBox(bx2 - bx1, 0.028, 0.036, (bx1 + bx2) / 2, railBottomY, bz2 - 0.055, mats.alumFasciaDark);
  if (bx1 < -0.02) {
    addBox(-bx1, 0.042, 0.055, bx1 / 2, railTopY, bz1 + 0.055, mats.alumFasciaDark);
    addBox(-bx1, 0.028, 0.036, bx1 / 2, railBottomY, bz1 + 0.055, mats.alumFasciaDark);
  }

  // Main structural railing posts
  const postH = railTopY - deckY;
  const postMidY = deckY + postH / 2;
  for (let z = bz1 + 0.06; z <= bz2 - 0.04; z += 1.35) {
    addBox(0.044, postH, 0.044, bx1 + 0.055, postMidY, z, mats.alumFasciaDark);
  }
  addBox(0.044, postH, 0.044, bx1 + 0.055, postMidY, bz2 - 0.055, mats.alumFasciaDark);
  addBox(0.044, postH, 0.044, (bx1 + bx2) / 2, postMidY, bz2 - 0.055, mats.alumFasciaDark);
  addBox(0.044, postH, 0.044, bx2 - 0.04, postMidY, bz2 - 0.055, mats.alumFasciaDark);

  // Crisp RAL 9017 vertical steel pickets (מעקה מסגרות) in ONE single InstancedMesh draw call!
  const picketH = railTopY - railBottomY;
  const picketMidY = (railTopY + railBottomY) / 2;
  const picketPositions = [];
  for (let z = bz1 + 0.14; z < bz2 - 0.10; z += 0.115) {
    picketPositions.push([bx1 + 0.055, picketMidY, z]);
  }
  for (let x = bx1 + 0.16; x < bx2 - 0.08; x += 0.115) {
    picketPositions.push([x, picketMidY, bz2 - 0.055]);
  }
  if (bx1 < -0.02) {
    for (let x = bx1 + 0.16; x < -0.04; x += 0.115) {
      picketPositions.push([x, picketMidY, bz1 + 0.055]);
    }
  }
  const picketGeo = new THREE.BoxGeometry(0.016, picketH, 0.016);
  const picketInst = new THREE.InstancedMesh(picketGeo, mats.alumFasciaDark, picketPositions.length);
  const pDummy = new THREE.Object3D();
  picketPositions.forEach(([px, py, pz], i) => {
    pDummy.position.set(px, py, pz);
    pDummy.updateMatrix();
    picketInst.setMatrixAt(i, pDummy.matrix);
  });
  picketInst.instanceMatrix.needsUpdate = true;
  picketInst.castShadow = true;
  picketInst.receiveShadow = true;
  archGroup.add(picketInst);

  // Colliders for balcony perimeter so user can't fall off 4th floor!
  colliders.push({ minX: bx1 - 0.15, maxX: bx1 + 0.12, minZ: bz1, maxZ: bz2 });
  colliders.push({ minX: bx1, maxX: bx2, minZ: bz2 - 0.12, maxZ: bz2 + 0.15 });
  colliders.push({ minX: bx1, maxX: bx2, minZ: bz1 - 0.15, maxZ: bz1 + 0.05 });

  // Balcony Water Tap & Gas Connection Point on Living exterior wall (per spec)
  const tapBox = addBox(0.08, 0.16, 0.14, bx2 - 0.04, 0.55, 11.2, mats.alumFasciaDark);
  tapBox.name = 'balcony_gas_water_point';
  const tapSpout = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.11, 8), mats.chrome);
  tapSpout.rotation.z = Math.PI / 2;
  tapSpout.position.set(bx2 - 0.09, 0.45, 10.95);
  archGroup.add(tapSpout);

  // 7. Ceilings, Dropped Gypsum A/C Soffit, Staggered Floor-5 Balcony Overhang & Open Sukkah Pergola
  // Main 3.00m apartment ceiling slabs
  addBox(12.26, 0.16, 4.89, 6.13, H + 0.08, 2.445, mats.ceiling, ceilingGroup, false, true);
  addBox(7.27, 0.16, 7.05, 5.335, H + 0.08, 8.265, mats.ceiling, ceilingGroup, false, true);
  addBox(3.47, 0.16, 4.46, 12.125, H + 0.08, 6.37, mats.ceiling, ceilingGroup, false, true);

  // Balcony Overhead: Northern 4.08m COVERED by Floor 5's 12m² balcony slab with warm Oak Wood-Look Soffit!
  const bCenterX = (bx1 + bx2) / 2;
  const coveredCenterZ = bz1 + coveredLen / 2;
  // Dark RAL 9017 fascia slab body (Floor 5 slab underside at y = 3.04m, thickness 34cm matching +17.20m)
  addBox(b.w * S + 0.04, 0.34, coveredLen + 0.04, bCenterX, H + 0.21, coveredCenterZ, mats.alumFasciaDark, ceilingGroup, true, true);
  // Warm Oak Wood-Look Soffit cladding (חיפוי דמוי עץ אלון) directly underneath Floor 5 balcony!
  const soffitPlane = new THREE.Mesh(new THREE.PlaneGeometry(b.w * S - 0.08, coveredLen - 0.08), mats.balconyOakSoffit);
  soffitPlane.rotation.x = Math.PI / 2;
  soffitPlane.position.set(bCenterX, H + 0.036, coveredCenterZ);
  soffitPlane.receiveShadow = true;
  ceilingGroup.add(soffitPlane);

  // Southern 2.77m OPEN-TO-SKY SUKKAH ZONE with 4 architectural dark-aluminum pergola ribs at Floor 5 level!
  const sukkahLen = bz2 - sukkahSplitZ;
  // Outer west edge beam connecting Floor 5 Apt 21 balcony to Floor 5 Apt 24 balcony
  addBox(0.14, 0.28, sukkahLen, bx1 + 0.07, H + 0.20, sukkahSplitZ + sukkahLen / 2, mats.alumFasciaDark, ceilingGroup, true, true);
  // 4 spaced pergola ribs across the open Sukkah sky cutout (exact match to Floor 5 permit plan!)
  for (let i = 1; i <= 4; i++) {
    const rz = sukkahSplitZ + (i / 5) * sukkahLen;
    addBox(b.w * S - 0.12, 0.16, 0.10, bCenterX + 0.04, H + 0.22, rz, mats.alumFasciaDark, ceilingGroup, true, true);
  }

  // Dropped Gypsum A/C Bulkhead (2.65m height) over Hallway + Kitchen edge with black Linear Slot Diffusers
  const soffitY = 2.65;
  const soffitH = H - soffitY;
  // Hallway A/C soffit
  addBox(6.3, soffitH, 1.05, 7.25, soffitY + soffitH / 2, 4.25, mats.ceiling, ceilingGroup, false, true);
  // Kitchen & Dining side soffit with sleek linear AC slot facing living room!
  addBox(5.1, soffitH, 1.15, 4.45, soffitY + soffitH / 2, 9.65, mats.ceiling, ceilingGroup, false, true);
  // Linear slot diffusers (black recessed grilles)
  addBox(2.4, 0.05, 0.03, 4.45, soffitY + 0.14, 9.07, mats.aluminumDark, ceilingGroup, false, false);
  addBox(1.8, 0.05, 0.03, 6.9, soffitY + 0.14, 4.78, mats.aluminumDark, ceilingGroup, false, false);

  // Recessed ceiling LED downlights throughout apartment + 2 warm recessed balcony oak-soffit spots
  const downlightCoords = [
    [3.1, H, 5.8], [4.9, H, 5.8], [3.1, H, 7.4], [4.9, H, 7.4],
    [7.35, H, 6.1], [7.35, H, 9.2], [2.7, H, 10.6], [5.2, H, 10.6],
    [5.6, soffitY, 4.25], [7.3, soffitY, 4.25], [9.2, soffitY, 4.25],
    [1.6, H, 1.5], [3.0, H, 1.5], [1.45, H, 3.9],
    [5.55, H, 1.9], [8.1, H, 2.55], [10.7, H, 1.9], [12.1, H, 6.3], [9.85, H, 6.6],
    [0.26, H + 0.03, 5.85], [0.26, H + 0.03, 8.20], // Balcony covered soffit LEDs
  ];
  for (const [dx, dy, dz] of downlightCoords) {
    const trim = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.012, 16), mats.aluminumDark);
    trim.position.set(dx, dy - 0.005, dz);
    ceilingGroup.add(trim);
    const bulb = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.01, 16), mats.ledWarm);
    bulb.position.set(dx, dy - 0.009, dz);
    ceilingGroup.add(bulb);
  }

  // Balcony Ceiling Fan with Integrated Light — centered cleanly under the covered 4.08m oak soffit!
  const fanGroup = new THREE.Group();
  fanGroup.position.set(0.26, H + 0.02, 7.05);
  const fanRod = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.28, 12), mats.aluminumDark);
  fanRod.position.y = -0.14;
  fanGroup.add(fanRod);
  const fanHub = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.09, 20), mats.aluminumDark);
  fanHub.position.y = -0.28;
  fanGroup.add(fanHub);
  const fanLight = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.025, 20), mats.ledWarm);
  fanLight.position.y = -0.33;
  fanGroup.add(fanLight);
  const fanBlades = new THREE.Group();
  fanBlades.position.y = -0.27;
  for (let i = 0; i < 3; i++) {
    const bladePivot = new THREE.Group();
    bladePivot.rotation.y = (i * Math.PI * 2) / 3;
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.014, 0.13), mats.walnut);
    blade.position.x = 0.36;
    blade.rotation.x = 0.12;
    bladePivot.add(blade);
    fanBlades.add(bladePivot);
  }
  fanGroup.add(fanBlades);
  ceilingGroup.add(fanGroup);

  function setMasterBathShift(shiftMeters = 0) {
    masterBathShiftGroup.position.z = shiftMeters;
    const isSlim = shiftMeters > 0.01;
    masterFloorExt.visible = isSlim;
    masterBathE2Std.visible = !isSlim;
    masterBathE2Slim.visible = isSlim;
    if (masterBathNCollider) {
      masterBathNCollider.minZ = 3.09 + shiftMeters;
      masterBathNCollider.maxZ = 3.19 + shiftMeters;
    }
    if (masterBathE1Collider) {
      masterBathE1Collider.minZ = 3.19 + shiftMeters;
      masterBathE1Collider.maxZ = 3.34 + shiftMeters;
    }
    if (masterBathE2Collider) {
      masterBathE2Collider.minZ = 4.12 + shiftMeters;
    }
  }

  return {
    archGroup,
    ceilingGroup,
    walkableMeshes,
    colliders,
    interactiveDoors,
    fanBlades,
    setMasterBathShift,
  };
}
