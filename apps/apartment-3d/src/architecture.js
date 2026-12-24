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
  addBox(12.26, 0.24, 4.89, 6.13, -0.13, 2.445, mats.wallExterior, archGroup, false, true);
  addBox(10.22, 0.24, 6.90, 3.86, -0.13, 8.34, mats.wallExterior, archGroup, false, true);
  addBox(3.47, 0.24, 4.46, 12.125, -0.13, 6.37, mats.wallExterior, archGroup, false, true);

  // 2. Room Floors (1:1 exact polygons from plan)
  for (const r of plan.rooms) {
    const rw = r.w * S, rh = r.h * S;
    const cx = (r.x + r.w / 2) * S;
    const cz = (r.y + r.h / 2) * S;
    let fMat;
    if (r.floor_type === 'porcelain') fMat = mats.makePorcelainFloor(rw, rh);
    else if (r.floor_type === 'wet_tile') fMat = mats.makeWetFloor(rw, rh);
    else if (r.floor_type === 'deck') fMat = mats.makeDeckFloor(rw, rh);
    else fMat = mats.makeWetFloor(rw, rh);

    const floorY = r.floor_type === 'deck' ? -0.004 : 0.002;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(rw, rh), fMat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(cx, floorY, cz);
    mesh.receiveShadow = true;
    mesh.userData = { walkable: true, roomId: r.id, roomName: r.name_he };
    archGroup.add(mesh);
    walkableMeshes.push(mesh);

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

  // 3. Solid Walls + Baseboards + Colliders
  for (const w of plan.walls) {
    const ww = (w.x2 - w.x1) * S;
    const wd = (w.y2 - w.y1) * S;
    const cx = ((w.x1 + w.x2) / 2) * S;
    const cz = ((w.y1 + w.y2) / 2) * S;
    const mat = w.type === 'mamad' ? mats.wallMamad : mats.wallInterior;
    addBox(ww, H, wd, cx, H / 2, cz, mat);

    // Subtle 8cm porcelain baseboard wrap around interior partitions & inner faces
    if (w.type === 'interior' || w.type === 'mamad' || w.type === 'exterior') {
      addBox(ww + 0.012, 0.08, wd + 0.012, cx, 0.04, cz, mats.baseboard, archGroup, false, true);
    }

    colliders.push({
      minX: w.x1 * S,
      maxX: w.x2 * S,
      minZ: w.y1 * S,
      maxZ: w.y2 * S,
    });
  }

  // Wet room limestone wall cladding lining inside Master Bath, Main Bath, Guest WC
  const wetLinings = [
    // Master Bath interior (X: 22..274, Y: 319..467; leave West wall open for frosted window!)
    [2.52, H, 0.014, 1.48, H / 2, 3.198],
    [2.52, H, 0.014, 1.48, H / 2, 4.662],
    // Main Bath interior (X: 704..924, Y: 137..372)
    [0.014, H, 2.35, 7.048, H / 2, 2.545],
    [0.014, H, 1.75, 9.232, H / 2, 2.845],
    [2.20, H, 0.014, 8.14, H / 2, 1.378],
    // Guest WC interior (X: 934..1039, Y: 555..775)
    [1.05, H, 0.014, 9.865, H / 2, 5.558],
    [1.05, H, 0.014, 9.865, H / 2, 7.742],
    [0.014, H, 2.20, 10.382, H / 2, 6.65],
  ];
  for (const [lw, lh, ld, lx, ly, lz] of wetLinings) {
    const wm = mats.makeBathWall(Math.max(lw, ld), lh);
    addBox(lw, lh, ld, lx, ly, lz, wm, archGroup, false, true);
  }

  // 4. Windows, Electric Rolling Shutter Boxes & Sliding Vitrine
  for (const win of plan.windows) {
    const ww = (win.x2 - win.x1) * S;
    const wd = (win.y2 - win.y1) * S;
    const cx = ((win.x1 + win.x2) / 2) * S;
    const cz = ((win.y1 + win.y2) / 2) * S;
    const sill = win.sill_cm * S;
    const head = win.head_cm * S;
    const openH = head - sill;
    const horiz = ww >= wd;

    // Sill wall below window
    if (sill > 0.02) {
      addBox(ww, sill, wd, cx, sill / 2, cz, mats.wallInterior);
      // Marble/aluminum windowsill ledge
      addBox(ww + (horiz ? 0 : 0.04), 0.03, wd + (horiz ? 0.04 : 0), cx, sill + 0.015, cz, mats.marbleQuartz, archGroup, false, true);
    }

    // Lintel / header wall above window (houses recessed electric rolling shutter box)
    if (H - head > 0.02) {
      addBox(ww, H - head, wd, cx, head + (H - head) / 2, cz, mats.wallInterior);
    }

    const frameMat = win.mamad ? mats.doorMamad : mats.aluminumDark;
    const glassMat = win.frosted ? mats.glassFrosted : mats.glassClear;
    const ft = 0.045; // sleek slim aluminum profile

    if (win.louver) {
      // Laundry alcove architectural aluminum louvers (מסתור כביסה)
      const numSlats = 20;
      for (let i = 0; i < numSlats; i++) {
        const sy = 0.15 + (i / numSlats) * (openH - 0.2);
        const slat = new THREE.Mesh(new THREE.BoxGeometry(ww - 0.06, 0.02, 0.12), mats.aluminumDark);
        slat.position.set(cx, sy, cz);
        slat.rotation.x = 0.35;
        archGroup.add(slat);
      }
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
    const hx = d.hinge[0] * S, hz = d.hinge[1] * S;
    const lx = d.latch[0] * S, lz = d.latch[1] * S;
    const dw = Math.hypot(lx - hx, lz - hz);
    const dh = d.height * S;
    const mx = (hx + lx) / 2, mz = (hz + lz) / 2;
    const isHoriz = Math.abs(lx - hx) > Math.abs(lz - hz);

    // Lintel wall above doorway up to 3.00m ceiling
    if (isHoriz) {
      addBox(dw + 0.04, H - dh, cfg.wallThick, mx, dh + (H - dh) / 2, mz, mats.wallInterior);
    } else {
      addBox(cfg.wallThick, H - dh, dw + 0.04, mx, dh + (H - dh) / 2, mz, mats.wallInterior);
    }

    // Wide Pandoor / Rab-Bariach / Mamad door frame architraves
    const frameMat = d.type === 'entrance' ? mats.doorEntrance : (d.type === 'mamad' ? mats.doorMamad : mats.doorInterior);
    const frameThick = cfg.wallThick + 0.035;
    if (isHoriz) {
      addBox(dw + 0.14, 0.08, frameThick, mx, dh + 0.02, mz, frameMat);
      addBox(0.06, dh, frameThick, Math.min(hx, lx) - 0.02, dh / 2, mz, frameMat);
      addBox(0.06, dh, frameThick, Math.max(hx, lx) + 0.02, dh / 2, mz, frameMat);
    } else {
      addBox(frameThick, 0.08, dw + 0.14, mx, dh + 0.02, mz, frameMat);
      addBox(frameThick, dh, 0.06, mx, dh / 2, Math.min(hz, lz) - 0.02, frameMat);
      addBox(frameThick, dh, 0.06, mx, dh / 2, Math.max(hz, lz) + 0.02, frameMat);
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
    archGroup.add(pivot);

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

  // 6. Sun Balcony Glass Balustrade, Overhead Slab, Ceiling Fan & Utility Points (מרפסת 20 מ"ר)
  const b = plan.balcony_railing;
  const bx1 = b.x * S, bx2 = (b.x + b.w) * S;
  const bz1 = b.y * S, bz2 = (b.y + b.h) * S;
  const railH = b.height_cm * S;

  // Low concrete curb + tempered glass railing + dark aluminum top handrail (West & South edges)
  addBox(0.12, 0.12, bz2 - bz1, bx1 + 0.06, 0.05, (bz1 + bz2) / 2, mats.wallExterior);
  addBox(bx2 - bx1, 0.12, 0.12, (bx1 + bx2) / 2, 0.05, bz2 - 0.06, mats.wallExterior);
  addBox(0.02, railH - 0.12, bz2 - bz1 - 0.1, bx1 + 0.06, 0.12 + (railH - 0.12) / 2, (bz1 + bz2) / 2, mats.glassBalcony, archGroup, false, false);
  addBox(bx2 - bx1 - 0.1, railH - 0.12, 0.02, (bx1 + bx2) / 2, 0.12 + (railH - 0.12) / 2, bz2 - 0.06, mats.glassBalcony, archGroup, false, false);
  // Handrails
  addBox(0.06, 0.04, bz2 - bz1, bx1 + 0.06, railH, (bz1 + bz2) / 2, mats.aluminumDark);
  addBox(bx2 - bx1, 0.04, 0.06, (bx1 + bx2) / 2, railH, bz2 - 0.06, mats.aluminumDark);
  // Railing vertical stanchions
  for (let z = bz1 + 0.1; z <= bz2; z += 1.35) {
    addBox(0.045, railH, 0.045, bx1 + 0.06, railH / 2, z, mats.aluminumDark);
  }
  addBox(0.045, railH, 0.045, (bx1 + bx2) / 2, railH / 2, bz2 - 0.06, mats.aluminumDark);

  // Colliders for balcony perimeter so user can't fall off 4th floor!
  colliders.push({ minX: bx1 - 0.15, maxX: bx1 + 0.12, minZ: bz1, maxZ: bz2 });
  colliders.push({ minX: bx1, maxX: bx2, minZ: bz2 - 0.12, maxZ: bz2 + 0.15 });
  colliders.push({ minX: bx1, maxX: bx2, minZ: bz1 - 0.15, maxZ: bz1 + 0.05 });

  // Balcony Water Tap & Gas Connection Point on Living exterior wall (per spec)
  const tapBox = addBox(0.08, 0.16, 0.14, bx2 - 0.04, 0.55, 11.2, mats.aluminumDark);
  tapBox.name = 'balcony_gas_water_point';
  const tapSpout = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.11, 8), mats.chrome);
  tapSpout.rotation.z = Math.PI / 2;
  tapSpout.position.set(bx2 - 0.09, 0.45, 10.95);
  archGroup.add(tapSpout);

  // 7. Ceilings, Dropped Gypsum A/C Soffit (מיזוג מיני מרכזי + תריסי סלוט), Recessed LEDs & Balcony Ceiling Fan
  // Main 3.00m apartment ceiling slabs
  addBox(12.26, 0.16, 4.89, 6.13, H + 0.08, 2.445, mats.ceiling, ceilingGroup, false, true);
  addBox(7.27, 0.16, 7.05, 5.335, H + 0.08, 8.265, mats.ceiling, ceilingGroup, false, true);
  addBox(3.47, 0.16, 4.46, 12.125, H + 0.08, 6.37, mats.ceiling, ceilingGroup, false, true);
  // Balcony overhead slab (Floor 5 balcony above)
  addBox(b.w * S, 0.18, b.h * S, (bx1 + bx2) / 2, H + 0.09, (bz1 + bz2) / 2, mats.wallExterior, ceilingGroup, true, true);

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

  // Recessed ceiling LED downlights throughout apartment
  const downlightCoords = [
    [3.1, H, 5.8], [4.9, H, 5.8], [3.1, H, 7.4], [4.9, H, 7.4],
    [7.35, H, 6.1], [7.35, H, 9.2], [2.7, H, 10.6], [5.2, H, 10.6],
    [5.6, soffitY, 4.25], [7.3, soffitY, 4.25], [9.2, soffitY, 4.25],
    [1.6, H, 1.5], [3.0, H, 1.5], [1.45, H, 3.9],
    [5.55, H, 1.9], [8.1, H, 2.55], [10.7, H, 1.9], [12.1, H, 6.3], [9.85, H, 6.6],
  ];
  for (const [dx, dy, dz] of downlightCoords) {
    const trim = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.012, 16), mats.aluminumDark);
    trim.position.set(dx, dy - 0.005, dz);
    ceilingGroup.add(trim);
    const bulb = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.01, 16), mats.ledWarm);
    bulb.position.set(dx, dy - 0.009, dz);
    ceilingGroup.add(bulb);
  }

  // Balcony Ceiling Fan with Integrated Light (מאוורר תקרה עם נקודת מאור)
  const fanGroup = new THREE.Group();
  fanGroup.position.set(0.25, H - 0.02, 8.35);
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

  return {
    archGroup,
    ceilingGroup,
    walkableMeshes,
    colliders,
    interactiveDoors,
    fanBlades,
  };
}
