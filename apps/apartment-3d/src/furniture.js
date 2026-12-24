import * as THREE from 'three';

const S = 0.01;

/**
 * Populates every room of Apartment 17 with bespoke architectural furniture,
 * kitchen cabinetry (Semel/Avivi + Caesarstone/Infinity + Tami 4 + Blum),
 * GROHE floating bathrooms, built-in closets, bedrooms, Mamad, and balcony terrace.
 */
export function buildFurniture(scene, plan, mats) {
  const furnGroup = new THREE.Group();
  furnGroup.name = 'furniture';
  scene.add(furnGroup);

  function box(w, h, d, x, y, z, mat, parent = furnGroup, cast = true, recv = true) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = cast;
    m.receiveShadow = recv;
    parent.add(m);
    return m;
  }

  function cyl(rt, rb, h, x, y, z, mat, parent = furnGroup, seg = 20) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  // Helper: Potted architectural Mediterranean plant
  function addPlant(x, z, scale = 1.0, parent = furnGroup) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    cyl(0.21 * scale, 0.16 * scale, 0.36 * scale, 0, 0.18 * scale, 0, mats.terracottaPot, g, 18);
    // Soil
    cyl(0.19 * scale, 0.19 * scale, 0.03 * scale, 0, 0.35 * scale, 0, mats.walnut, g, 14);
    // Branches & multi-cluster organic leaves
    const stems = [
      [0, 0, 0.92 * scale],
      [-0.12 * scale, 0.08 * scale, 0.72 * scale],
      [0.13 * scale, -0.07 * scale, 0.78 * scale],
    ];
    stems.forEach(([sx, sz, sh], idx) => {
      const stem = cyl(0.015 * scale, 0.022 * scale, sh, sx * 0.4, 0.35 * scale + sh / 2, sz * 0.4, mats.walnut, g, 8);
      stem.rotation.z = -sx * 0.8;
      stem.rotation.x = sz * 0.8;
      const leaf = new THREE.Mesh(
        new THREE.DodecahedronGeometry((0.24 - idx * 0.03) * scale, 1),
        idx % 2 === 0 ? mats.foliage : mats.foliageLight
      );
      leaf.scale.set(1.15, 0.88, 1.15);
      leaf.position.set(sx, 0.36 * scale + sh, sz);
      leaf.castShadow = true;
      g.add(leaf);
    });
    parent.add(g);
  }

  // Helper: Framed minimalist architectural wall art
  function addWallArt(x, y, z, w, h, rotY, artMat) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = rotY;
    box(w + 0.05, h + 0.05, 0.025, 0, 0, 0, mats.oak, g, true, true);
    box(w, h, 0.03, 0, 0, 0.004, artMat, g, false, true);
    furnGroup.add(g);
  }

  // Helper: Sculpted upholstered dining/desk chair
  function addChair(x, z, rotY, seatMat = mats.boucle, legMat = mats.oak) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    // 4 tapered legs
    for (const [lx, lz] of [[-0.19, -0.19], [0.19, -0.19], [-0.19, 0.19], [0.19, 0.19]]) {
      cyl(0.016, 0.012, 0.45, lx, 0.225, lz, legMat, g, 10);
    }
    // Seat cushion
    box(0.46, 0.06, 0.46, 0, 0.46, 0, seatMat, g);
    // Curved wrap backrest
    box(0.46, 0.34, 0.055, 0, 0.65, -0.20, seatMat, g);
    furnGroup.add(g);
  }

  // Helper: Cozy luxury bed (King or Single/120cm)
  function addBed(x, z, width, length, rotY, isKing = false) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    // Platform base + legs
    box(width + 0.08, 0.24, length + 0.08, 0, 0.16, 0, mats.boucleWarm, g);
    // Upholstered tall headboard
    box(width + 0.14, 1.12, 0.11, 0, 0.56, -length / 2 - 0.02, mats.boucleWarm, g);
    // Crisp white mattress
    box(width, 0.24, length, 0, 0.38, 0, mats.whiteLinen, g);
    // Sage-green linen duvet folded across lower 72%
    box(width + 0.03, 0.21, length * 0.72, 0, 0.415, length * 0.15, mats.sageLinen, g);
    // White folded top sheet strip
    box(width + 0.035, 0.22, 0.24, 0, 0.42, -length * 0.22, mats.whiteLinen, g);
    // Pillows
    const pCount = isKing ? 2 : 1;
    for (let i = 0; i < pCount; i++) {
      const px = isKing ? (i === 0 ? -0.44 : 0.44) : 0;
      const p1 = box(isKing ? 0.72 : 0.68, 0.16, 0.42, px, 0.57, -length / 2 + 0.30, mats.whiteLinen, g);
      p1.rotation.x = 0.22;
      const p2 = box(isKing ? 0.56 : 0.52, 0.14, 0.30, px, 0.57, -length / 2 + 0.48, mats.boucle, g);
      p2.rotation.x = 0.32;
    }
    furnGroup.add(g);
  }

  // Helper: Modern study desk with slim monitor, keyboard & desk lamp
  function addStudyDesk(x, z, w, d, rotY) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    box(w, 0.04, d, 0, 0.74, 0, mats.oak, g);
    box(0.04, 0.73, d - 0.06, -w / 2 + 0.04, 0.365, 0, mats.aluminumDark, g);
    box(0.04, 0.73, d - 0.06, w / 2 - 0.04, 0.365, 0, mats.aluminumDark, g);
    // Side drawer unit
    box(0.38, 0.56, d - 0.06, w / 2 - 0.24, 0.44, 0, mats.closetFront, g);
    // Monitor
    box(0.58, 0.35, 0.02, -0.08, 1.03, -d / 2 + 0.12, mats.blackGlass, g);
    box(0.04, 0.18, 0.03, -0.08, 0.84, -d / 2 + 0.10, mats.aluminumDark, g);
    box(0.22, 0.015, 0.15, -0.08, 0.768, -d / 2 + 0.12, mats.aluminumDark, g);
    // Keyboard
    box(0.32, 0.012, 0.12, -0.08, 0.766, 0.08, mats.aluminumDark, g);
    // Brass desk lamp
    cyl(0.06, 0.07, 0.02, -w / 2 + 0.18, 0.77, -d / 2 + 0.16, mats.brushedBrass, g, 12);
    cyl(0.008, 0.008, 0.36, -w / 2 + 0.18, 0.95, -d / 2 + 0.16, mats.brushedBrass, g, 8);
    cyl(0.05, 0.09, 0.11, -w / 2 + 0.22, 1.11, -d / 2 + 0.18, mats.ledWarm, g, 14);
    furnGroup.add(g);
  }

  // Helper: Wall-hung GROHE toilet + concealed cistern flush plate
  function addGroheToilet(x, z, rotY) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    // Sculpted wall-hung ceramic bowl (floating 12cm off floor!)
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.14, 0.31, 20), mats.ceramicWhite);
    bowl.scale.set(1.0, 1.0, 1.32);
    bowl.position.set(0, 0.28, 0.28);
    bowl.castShadow = true;
    g.add(bowl);
    box(0.36, 0.29, 0.24, 0, 0.29, 0.12, mats.ceramicWhite, g);
    // Soft-close thin seat lid
    const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.185, 0.185, 0.03, 20), mats.ceramicWhite);
    lid.scale.set(1.0, 1.0, 1.32);
    lid.position.set(0, 0.445, 0.28);
    g.add(lid);
    // Concealed GROHE flush plate on wall behind
    box(0.20, 0.14, 0.015, 0, 1.08, 0.01, mats.chrome, g);
    box(0.06, 0.08, 0.02, -0.04, 1.08, 0.014, mats.aluminumDark, g);
    box(0.04, 0.08, 0.02, 0.04, 1.08, 0.014, mats.aluminumDark, g);
    furnGroup.add(g);
  }

  // Helper: Floating designer bathroom vanity + integrated sink + backlit LED mirror
  function addFloatingVanity(x, z, w, d, rotY, mirrorShape = 'rect') {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    // Floating fluted oak cabinet (26cm above floor!)
    box(w, 0.54, d, 0, 0.56, 0, mats.flutedOak, g);
    // Integrated sculpted white quartz/ceramic top
    box(w + 0.02, 0.05, d + 0.02, 0, 0.855, 0, mats.ceramicWhite, g);
    // Basin recess
    box(Math.min(0.52, w * 0.68), 0.03, d * 0.65, 0, 0.87, 0.02, mats.marbleQuartz, g);
    // Matte-black designer faucet
    cyl(0.016, 0.018, 0.18, 0, 0.96, -d / 2 + 0.08, mats.aluminumDark, g, 12);
    box(0.022, 0.022, 0.13, 0, 1.04, -d / 2 + 0.14, mats.aluminumDark, g);
    // Backlit LED mirror above vanity
    if (mirrorShape === 'round') {
      const glow = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.015, 28), mats.ledWarm);
      glow.rotation.x = Math.PI / 2;
      glow.position.set(0, 1.56, -d / 2 + 0.015);
      g.add(glow);
      const mir = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.02, 28), mats.mirror);
      mir.rotation.x = Math.PI / 2;
      mir.position.set(0, 1.56, -d / 2 + 0.025);
      g.add(mir);
    } else {
      const mw = w * 0.92;
      box(mw + 0.05, 0.78, 0.015, 0, 1.54, -d / 2 + 0.015, mats.ledWarm, g, false, false);
      box(mw, 0.72, 0.022, 0, 1.54, -d / 2 + 0.026, mats.mirror, g, false, false);
    }
    furnGroup.add(g);
  }

  // =========================================================================
  // 1. BUILT-IN FULL-HEIGHT CLOSETS (All 7 closets from the floor plan!)
  // =========================================================================
  for (const cl of plan.built_in_closets) {
    const cw = cl.w * S, cd = cl.h * S;
    const cx = (cl.x + cl.w / 2) * S, cz = (cl.y + cl.h / 2) * S;
    const ch = 2.62;
    box(cw, ch, cd, cx, ch / 2, cz, mats.closetFront);
    // Top fascia filler to ceiling
    box(cw, 3.0 - ch, cd, cx, ch + (3.0 - ch) / 2, cz, mats.wallInterior);
    // Door reveal lines & slim vertical bronze handles on the facing side
    const isLongX = cw > cd;
    const numDoors = Math.max(2, Math.round((isLongX ? cw : cd) / 0.52));
    for (let i = 0; i < numDoors; i++) {
      const frac = (i + 0.5) / numDoors - 0.5;
      if (isLongX) {
        const hx = cx + frac * cw;
        const hz = cl.facing === 'south' ? cz + cd / 2 + 0.012 : cz - cd / 2 - 0.012;
        box(0.012, 0.75, 0.018, hx + 0.04, 1.25, hz, mats.brushedBrass, furnGroup, false, false);
      } else {
        const hz = cz + frac * cd;
        const hx = cl.facing === 'east' ? cx + cw / 2 + 0.012 : cx - cw / 2 - 0.012;
        box(0.018, 0.75, 0.012, hx, 1.25, hz + 0.04, mats.brushedBrass, furnGroup, false, false);
      }
    }
  }

  // =========================================================================
  // 2. LIVING ROOM (חדר מגורים) — Matching PDF render + Floor Plan
  // =========================================================================
  // Large woven sage-stone area rug
  box(2.75, 0.014, 2.75, 4.02, 0.008, 6.55, mats.rug, furnGroup, false, true);

  // Plush 3-Seat Bouclé Sofa facing North toward TV wall (X=2.90..5.10, Z=7.30..8.22)
  const sofa = new THREE.Group();
  sofa.position.set(4.0, 0, 7.75);
  box(2.26, 0.24, 0.94, 0, 0.16, 0, mats.boucle, sofa);            // Base
  box(2.26, 0.52, 0.20, 0, 0.54, 0.37, mats.boucle, sofa);         // Backrest
  box(0.20, 0.42, 0.94, -1.03, 0.45, 0, mats.boucle, sofa);        // Left arm
  box(0.20, 0.42, 0.94, 1.03, 0.45, 0, mats.boucle, sofa);         // Right arm
  for (let i = -1; i <= 1; i++) {
    box(0.60, 0.16, 0.74, i * 0.62, 0.36, -0.07, mats.boucleWarm, sofa); // Seat cushions
    const backCush = box(0.58, 0.36, 0.16, i * 0.62, 0.56, 0.21, mats.boucle, sofa);
    backCush.rotation.x = -0.18;
  }
  // Sage & warm throw pillows on sofa
  const tp1 = box(0.36, 0.34, 0.12, -0.78, 0.54, 0.08, mats.sageLinen, sofa);
  tp1.rotation.set(-0.2, 0.35, 0.1);
  const tp2 = box(0.34, 0.32, 0.12, 0.76, 0.54, 0.08, mats.sageLinen, sofa);
  tp2.rotation.set(-0.2, -0.35, -0.1);
  furnGroup.add(sofa);

  // Two Sculpted Bouclé Armchairs on East side facing West toward Vitrine/Living
  for (const az of [5.85, 6.85]) {
    const ac = new THREE.Group();
    ac.position.set(5.48, 0, az);
    ac.rotation.y = -Math.PI / 2;
    box(0.78, 0.24, 0.78, 0, 0.16, 0, mats.boucle, ac);
    box(0.78, 0.48, 0.17, 0, 0.50, 0.31, mats.boucle, ac);
    box(0.14, 0.38, 0.78, -0.32, 0.42, 0, mats.boucle, ac);
    box(0.14, 0.38, 0.78, 0.32, 0.42, 0, mats.boucle, ac);
    box(0.50, 0.14, 0.58, 0, 0.35, -0.05, mats.boucleWarm, ac);
    furnGroup.add(ac);
  }

  // Sculptural Two-Tier Travertine & Walnut Coffee Table (centered on rug)
  cyl(0.54, 0.52, 0.05, 3.85, 0.36, 6.45, mats.marbleQuartz, furnGroup, 32);
  cyl(0.24, 0.26, 0.34, 3.85, 0.17, 6.45, mats.flutedOak, furnGroup, 24);
  cyl(0.32, 0.32, 0.04, 4.42, 0.43, 6.26, mats.walnut, furnGroup, 28);
  cyl(0.03, 0.03, 0.41, 4.42, 0.21, 6.26, mats.aluminumDark, furnGroup, 12);
  // Decorative art book & ceramic vase on coffee table
  box(0.28, 0.035, 0.22, 3.74, 0.405, 6.48, mats.whiteLinen);
  cyl(0.055, 0.075, 0.21, 4.02, 0.49, 6.38, mats.terracottaPot, furnGroup, 16);

  // Floating Fluted-Walnut Media Console + 75" Wall-Mounted OLED TV on North Living Wall (Z=4.77)
  box(2.35, 0.34, 0.38, 3.82, 0.44, 4.98, mats.walnut);
  box(2.37, 0.03, 0.40, 3.82, 0.625, 4.98, mats.marbleQuartz);
  // 75" Ultra-slim OLED TV
  box(1.72, 0.98, 0.035, 3.82, 1.38, 4.82, mats.aluminumDark);
  box(1.66, 0.92, 0.01, 3.82, 1.38, 4.84, mats.tvScreen, furnGroup, false, false);

  // Floor-to-Ceiling Sheer Pleated Linen Curtains flanking the 3.2m West Vitrine (just like PDF render!)
  for (const cz of [5.16, 8.34]) {
    for (let f = 0; f < 5; f++) {
      const wave = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 2.94, 12), mats.curtainSheer);
      wave.position.set(2.04 + (f % 2) * 0.025, 1.48, cz + (cz < 6 ? f * 0.09 : -f * 0.09));
      furnGroup.add(wave);
    }
  }
  // Indoor Fiddle-Leaf Fig Plant next to Vitrine
  addPlant(2.32, 5.15, 1.15);

  // =========================================================================
  // 3. LUXURY KITCHEN (מטבח סמל / אביבי + שיש אינפיניטי/קיסר + אי + תמי 4)
  // =========================================================================
  // South 495cm Cabinetry Run (X = 1.92..6.87, against Z = 11.57)
  // Two tall walnut oven/pantry towers (X = 1.92..3.12, 120cm wide, 2.55m high)
  box(1.20, 2.55, 0.64, 2.52, 1.275, 11.24, mats.kitchenTallWalnut);
  // Built-in glossy black oven + microwave in right tower
  box(0.56, 0.56, 0.03, 2.82, 1.18, 10.91, mats.blackGlass);
  box(0.46, 0.025, 0.035, 2.82, 1.41, 10.89, mats.aluminumDark);
  box(0.56, 0.38, 0.03, 2.82, 1.72, 10.91, mats.blackGlass);

  // Lower base cabinets (X = 3.12..5.97, 285cm)
  box(2.85, 0.86, 0.64, 4.545, 0.43, 11.24, mats.kitchenCabinet);
  // Taj Mahal Infinity/Caesarstone quartz countertop + full-height marble backsplash
  box(2.86, 0.045, 0.66, 4.545, 0.882, 11.23, mats.marbleQuartz);
  box(2.86, 0.62, 0.025, 4.545, 1.21, 11.55, mats.marbleQuartz, furnGroup, false, true);
  // Upper cabinets above counter (X = 3.12..5.97, Y = 1.52..2.55)
  box(2.85, 1.03, 0.36, 4.545, 2.035, 11.38, mats.kitchenCabinet);
  // Under-cabinet warm LED light strip
  box(2.75, 0.015, 0.02, 4.545, 1.515, 11.30, mats.ledWarm, furnGroup, false, false);

  // Undermount Sink + Matte-Black Pull-Down Faucet + Tami 4 Water Bar
  box(0.74, 0.04, 0.44, 4.82, 0.892, 11.22, mats.stainless);
  cyl(0.018, 0.02, 0.34, 4.82, 1.07, 11.46, mats.aluminumDark, furnGroup, 12);
  box(0.024, 0.024, 0.19, 4.82, 1.23, 11.37, mats.aluminumDark);
  // Tami 4 bar right next to sink (per specification!)
  box(0.24, 0.35, 0.30, 5.48, 1.08, 11.36, mats.aluminumDark);
  box(0.22, 0.11, 0.02, 5.48, 1.18, 11.205, mats.chrome);

  // Wide Stainless French-Door Refrigerator (X = 5.97..6.87, 90cm wide)
  box(0.88, 1.88, 0.72, 6.42, 0.94, 11.20, mats.stainless);
  box(0.012, 1.86, 0.02, 6.42, 0.94, 10.835, mats.aluminumDark);
  box(0.018, 0.65, 0.03, 6.36, 1.25, 10.815, mats.aluminumDark);
  box(0.018, 0.65, 0.03, 6.48, 1.25, 10.815, mats.aluminumDark);
  // Upper fridge enclosure cabinet
  box(0.90, 0.64, 0.68, 6.42, 2.23, 11.22, mats.kitchenTallWalnut);

  // Iconic Kitchen Island (260x100cm, X = 3.05..5.65, Z = 9.15..10.15) — Fluted Oak + Waterfall Quartz
  box(2.56, 0.87, 0.74, 4.35, 0.435, 9.76, mats.flutedOak);
  box(2.62, 0.048, 1.02, 4.35, 0.894, 9.65, mats.marbleQuartz);   // Overhang for bar stools on North
  box(0.048, 0.91, 1.02, 3.04, 0.455, 9.65, mats.marbleQuartz);   // Left waterfall slab
  box(0.048, 0.91, 1.02, 5.66, 0.455, 9.65, mats.marbleQuartz);   // Right waterfall slab

  // Flush 4-Zone Black Glass Induction Cooktop on Island
  box(0.76, 0.015, 0.56, 4.75, 0.922, 9.72, mats.blackGlass);
  for (const [bx, bz] of [[4.56, 9.58], [4.94, 9.58], [4.56, 9.86], [4.94, 9.86]]) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.075, 0.088, 20), mats.chrome);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(bx, 0.931, bz);
    furnGroup.add(ring);
  }
  // Wooden cutting board & ceramic fruit bowl on island
  box(0.38, 0.025, 0.26, 3.65, 0.932, 9.68, mats.oak);
  cyl(0.14, 0.09, 0.09, 3.55, 0.96, 9.38, mats.ceramicWhite, furnGroup, 20);

  // 4 Designer Bar Stools along North side of Island (matching PDF render!)
  for (const sx of [3.45, 4.05, 4.65, 5.25]) {
    const bs = new THREE.Group();
    bs.position.set(sx, 0, 8.98);
    for (const [lx, lz] of [[-0.17, -0.16], [0.17, -0.16], [-0.17, 0.16], [0.17, 0.16]]) {
      cyl(0.014, 0.011, 0.65, lx, 0.325, lz, mats.aluminumDark, bs, 10);
    }
    box(0.34, 0.015, 0.015, 0, 0.24, 0.16, mats.aluminumDark, bs);
    box(0.42, 0.06, 0.40, 0, 0.67, 0, mats.boucleWarm, bs);
    box(0.42, 0.22, 0.05, 0, 0.80, -0.18, mats.boucleWarm, bs);
    furnGroup.add(bs);
  }

  // 3 Slim Vertical Black Cylinder Pendant Lights over Island (directly from PDF render!)
  for (const px of [3.75, 4.35, 4.95]) {
    cyl(0.004, 0.004, 0.72, px, 2.29, 9.65, mats.aluminumDark, furnGroup, 8);
    cyl(0.032, 0.032, 0.28, px, 1.88, 9.65, mats.aluminumDark, furnGroup, 14);
    cyl(0.026, 0.026, 0.015, px, 1.735, 9.65, mats.ledWarm, furnGroup, 14);
  }

  // =========================================================================
  // 4. DINING AREA (פינת אוכל) + ENTRY SMART INTERCOM
  // =========================================================================
  // 130cm Round Natural Oak Dining Table + 6 Chairs (X=7.35, Z=7.65)
  cyl(0.66, 0.66, 0.045, 7.35, 0.75, 7.65, mats.oak, furnGroup, 36);
  cyl(0.18, 0.24, 0.73, 7.35, 0.365, 7.65, mats.flutedOak, furnGroup, 24);
  cyl(0.11, 0.08, 0.10, 7.35, 0.82, 7.65, mats.terracottaPot, furnGroup, 18);
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI * 2) / 6 + 0.2;
    const cx = 7.35 + Math.cos(a) * 0.92;
    const cz = 7.65 + Math.sin(a) * 0.92;
    addChair(cx, cz, -a + Math.PI / 2, mats.boucle, mats.oak);
  }
  // Sculptural Brass Ring Chandelier over Dining Table
  const chGroup = new THREE.Group();
  chGroup.position.set(7.35, 2.18, 7.65);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.018, 12, 36), mats.brushedBrass);
  ring.rotation.x = Math.PI / 2;
  chGroup.add(ring);
  const glowRing = new THREE.Mesh(new THREE.TorusGeometry(0.415, 0.011, 8, 36), mats.ledWarm);
  glowRing.rotation.x = Math.PI / 2;
  glowRing.position.y = -0.012;
  chGroup.add(glowRing);
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI * 2) / 3;
    cyl(0.003, 0.003, 0.82, Math.cos(a) * 0.41, 0.41, Math.sin(a) * 0.41, mats.aluminumDark, chGroup, 6);
  }
  furnGroup.add(chGroup);

  // Smart Color Video Intercom & Smart Home Switch Panel at Entrance (אינטרקום מסך צבעוני + חשמל חכם)
  box(0.02, 0.16, 0.24, 8.74, 1.46, 9.65, mats.blackGlass);
  box(0.025, 0.12, 0.19, 8.735, 1.46, 9.65, mats.tvScreen, furnGroup, false, false);
  box(0.015, 0.09, 0.16, 8.74, 1.24, 9.65, mats.whiteLinen);

  // Framed Art in Dining/Hallway
  addWallArt(8.73, 1.62, 9.0, 0.85, 0.62, -Math.PI / 2, mats.artArch);

  // =========================================================================
  // 5. MASTER BEDROOM (חדר שינה הורים 387×287) + MASTER BATH (252×148)
  // =========================================================================
  addBed(1.95, 1.32, 1.80, 2.02, 0, true);
  // Two floating walnut nightstands + warm brass bedside lamps
  for (const nx of [0.75, 3.15]) {
    box(0.48, 0.20, 0.40, nx, 0.44, 0.45, mats.walnut);
    cyl(0.055, 0.065, 0.14, nx, 0.61, 0.42, mats.brushedBrass, furnGroup, 14);
    cyl(0.09, 0.11, 0.18, nx, 0.76, 0.42, mats.ledWarm, furnGroup, 16);
  }
  // Bedroom rug & Wall-Mounted TV on South wall (facing bed)
  box(2.45, 0.012, 1.65, 1.95, 0.007, 1.92, mats.rug, furnGroup, false, true);
  box(1.18, 0.68, 0.03, 1.95, 1.45, 3.06, mats.aluminumDark);
  box(1.13, 0.63, 0.01, 1.95, 1.45, 3.04, mats.tvScreen, furnGroup, false, false);
  addWallArt(0.24, 1.58, 2.68, 0.65, 0.85, Math.PI / 2, mats.artBotanical);

  // Master Bathroom (X: 22..274, Z: 319..467)
  // Walk-in frameless glass shower on West end (X: 22..112)
  box(0.015, 2.15, 1.12, 1.12, 1.075, 3.76, mats.glassClear, furnGroup, false, false);
  box(0.025, 2.15, 0.025, 1.12, 1.075, 3.21, mats.aluminumDark);
  box(0.025, 2.15, 0.025, 1.12, 1.075, 4.32, mats.aluminumDark);
  // Rain showerhead + mixer on West wall
  cyl(0.13, 0.13, 0.018, 0.56, 2.28, 3.93, mats.aluminumDark, furnGroup, 20);
  box(0.34, 0.022, 0.022, 0.40, 2.29, 3.93, mats.aluminumDark);
  box(0.03, 0.16, 0.10, 0.25, 1.12, 3.93, mats.aluminumDark);
  // Wall-hung GROHE toilet (center, against South wall Z=4.66)
  addGroheToilet(1.52, 4.65, Math.PI);
  // Floating designer vanity + backlit round LED mirror (East-South, X=2.30, Z=4.40)
  addFloatingVanity(2.30, 4.41, 0.82, 0.48, Math.PI, 'round');

  // =========================================================================
  // 6. MIDDLE BEDROOM (חדר שינה צפוני 275×350)
  // =========================================================================
  addBed(4.78, 1.32, 1.06, 2.00, 0, false);
  addStudyDesk(6.62, 0.96, 1.32, 0.56, -Math.PI / 2);
  addChair(6.14, 0.96, Math.PI / 2, mats.boucleWarm, mats.aluminumDark);
  box(1.55, 0.012, 1.85, 5.65, 0.007, 1.95, mats.rug, furnGroup, false, true);
  addWallArt(4.21, 1.56, 1.65, 0.72, 0.52, Math.PI / 2, mats.artArch);

  // =========================================================================
  // 7. MAIN BATHROOM (אמבטיה 220×235) + LAUNDRY ALCOVE (מסתור כביסה)
  // =========================================================================
  // Built-in soaking bathtub along East wall (X=8.50..9.22, Z=2.02..3.68)
  box(0.72, 0.54, 1.66, 8.86, 0.27, 2.85, mats.ceramicWhite);
  box(0.56, 0.08, 1.44, 8.86, 0.52, 2.85, mats.marbleQuartz); // inner tub recess visual
  box(0.70, 1.45, 0.015, 8.86, 1.26, 2.75, mats.glassClear, furnGroup, false, false);
  cyl(0.11, 0.11, 0.018, 8.86, 2.25, 2.35, mats.aluminumDark, furnGroup, 18);
  // Wall-hung GROHE toilet (NW corner against West wall X=7.05)
  addGroheToilet(7.06, 1.72, Math.PI / 2);
  // Long floating vanity + wide backlit LED mirror along West wall (X=7.30, Z=2.92)
  addFloatingVanity(7.30, 2.94, 1.36, 0.48, Math.PI / 2, 'rect');

  // Laundry Alcove (X=7.04..9.24, Z=0.22..1.22): Stacked Washer & Dryer
  box(0.62, 0.85, 0.62, 7.45, 0.425, 0.85, mats.whiteLinen);
  cyl(0.21, 0.21, 0.03, 7.45, 0.46, 0.53, mats.blackGlass, furnGroup, 20);
  box(0.62, 0.85, 0.62, 8.15, 0.425, 0.85, mats.whiteLinen);
  cyl(0.21, 0.21, 0.03, 8.15, 0.46, 0.53, mats.blackGlass, furnGroup, 20);

  // =========================================================================
  // 8. EAST BEDROOM (חדר שינה מזרחי 270×349)
  // =========================================================================
  addBed(11.46, 1.32, 1.06, 2.00, 0, false);
  addStudyDesk(9.65, 0.96, 1.32, 0.56, Math.PI / 2);
  addChair(10.14, 0.96, -Math.PI / 2, mats.boucleWarm, mats.aluminumDark);
  box(1.55, 0.012, 1.85, 10.65, 0.007, 1.95, mats.rug, furnGroup, false, true);
  addWallArt(12.02, 1.56, 1.65, 0.72, 0.52, -Math.PI / 2, mats.artBotanical);

  // =========================================================================
  // 9. MAMAD / SAFE ROOM (חדר שינה / ממ"ד 297×396)
  // =========================================================================
  addBed(13.02, 7.26, 1.06, 2.00, Math.PI, false);
  addStudyDesk(12.82, 4.72, 1.36, 0.58, 0);
  addChair(12.82, 5.20, Math.PI, mats.boucleWarm, mats.aluminumDark);
  box(1.45, 0.012, 2.15, 12.15, 0.007, 6.65, mats.rug, furnGroup, false, true);
  addWallArt(13.59, 1.56, 6.2, 0.72, 0.52, -Math.PI / 2, mats.artArch);

  // =========================================================================
  // 10. GUEST WC (שירותי אורחים 105×220)
  // =========================================================================
  addGroheToilet(9.86, 7.73, Math.PI);
  addFloatingVanity(10.22, 6.62, 0.52, 0.30, -Math.PI / 2, 'round');

  // =========================================================================
  // 11. SUN BALCONY (מרפסת שמש 20 מ"ר) — Outdoor Dining, Umbrella & Olive Planters
  // =========================================================================
  // Outdoor Teak Dining Table (X=0.30, Z=8.45) + 6 Outdoor Chairs
  box(0.95, 0.045, 1.92, 0.32, 0.74, 8.45, mats.oak);
  for (const [lx, lz] of [[-0.42, -0.88], [0.42, -0.88], [-0.42, 0.88], [0.42, 0.88]]) {
    box(0.045, 0.73, 0.045, 0.32 + lx, 0.365, 8.45 + lz, mats.aluminumDark);
  }
  for (const cz of [7.82, 8.45, 9.08]) {
    addChair(-0.34, cz, Math.PI / 2, mats.boucleWarm, mats.aluminumDark);
    addChair(0.98, cz, -Math.PI / 2, mats.boucleWarm, mats.aluminumDark);
  }

  // Octagonal Sage-Green Patio Umbrella (South-West terrace corner, X=0.20, Z=10.15)
  const umb = new THREE.Group();
  umb.position.set(0.18, 0, 10.15);
  cyl(0.26, 0.28, 0.08, 0, 0.04, 0, mats.aluminumDark, umb, 16);
  cyl(0.025, 0.028, 2.38, 0, 1.19, 0, mats.aluminumDark, umb, 12);
  const canopy = new THREE.Mesh(new THREE.ConeGeometry(1.18, 0.34, 8), mats.sageLinen);
  canopy.position.y = 2.32;
  canopy.castShadow = true;
  umb.add(canopy);
  furnGroup.add(umb);

  // Lush Mediterranean Olive & Ficus Planter Troughs at North & South Ends of Balcony (matching floor plan!)
  for (const [px, pz, sc] of [
    [-0.78, 5.42, 1.15], [-0.15, 5.26, 0.95], [-0.82, 6.08, 1.0],
    [-0.78, 11.25, 1.2], [-0.15, 11.35, 1.0], [0.55, 11.32, 0.9],
  ]) {
    addPlant(px, pz, sc);
  }

  return furnGroup;
}
