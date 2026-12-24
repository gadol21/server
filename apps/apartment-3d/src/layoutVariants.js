import * as THREE from 'three';

/**
 * Builds selectable 3D architectural layout variants matching the exact 1:1 CAD options:
 * - Master Bedroom Option 1: West-wall King bed (0 wall moves), 119cm walkway, 287cm East wardrobe w/ TV niche + 132cm foyer closet
 * - Master Bedroom Option 2: West-wall King bed + 14cm wider nightstands (Master Bath shifted +14cm S), 301cm East wardrobe + 132cm foyer closet
 * - Public Zone Option B: L-Shaped Kitchen under West window (sink under window!) + spacious 215x95cm island (125/122/110cm passages)
 * - Public Zone Option D: Open U-Shape / West-Anchored Peninsula (303x95cm, 137cm internal kitchen aisle, 105cm to sofa, 326cm open entry)
 */
export function buildLayoutVariants(furnGroup, mats, h) {
  const { box, rbox, cyl, addAO, addPillow, addGooseneckFaucet, addChair, addBed, addWallArt, vasePts } = h;

  // Shared helper: sculpted designer bar stool (rotatable to face any edge of island/peninsula!)
  function addBarStool(x, z, rotY, parent) {
    const bs = new THREE.Group();
    bs.position.set(x, 0, z);
    bs.rotation.y = rotY;
    addAO(x, z, 0.54, 0.54, true, 0.005, 0.62, parent);
    for (const [lx, lz] of [[-0.17, -0.15], [0.17, -0.15], [-0.17, 0.15], [0.17, 0.15]]) {
      cyl(0.013, 0.010, 0.65, lx, 0.325, lz, mats.aluminumDark, bs, 12);
    }
    box(0.34, 0.014, 0.014, 0, 0.24, 0.15, mats.aluminumDark, bs);
    box(0.34, 0.014, 0.014, 0, 0.24, -0.15, mats.aluminumDark, bs);
    rbox(0.42, 0.068, 0.40, 0.025, 0, 0.67, 0, mats.boucleWarm, bs, true, true, 3);
    const sb = new THREE.Mesh(
      new THREE.CylinderGeometry(0.22, 0.22, 0.20, 20, 1, true, Math.PI * 0.66, Math.PI * 0.68),
      mats.boucleWarm.clone()
    );
    sb.material.side = THREE.DoubleSide;
    sb.position.set(0, 0.80, 0.02);
    sb.castShadow = true;
    bs.add(sb);
    parent.add(bs);
  }

  // Shared helper: plush rounded 3-seat bouclé sofa at custom Z position
  function addPlushSofa(x, z, parent) {
    const sofa = new THREE.Group();
    sofa.position.set(x, 0, z);
    addAO(x, z, 2.58, 1.18, false, 0.018, 0.82, parent);
    rbox(2.14, 0.06, 0.80, 0.015, 0, 0.04, 0, mats.walnut, sofa);
    rbox(2.32, 0.24, 0.90, 0.07, 0, 0.19, 0, mats.boucle, sofa);
    rbox(2.32, 0.52, 0.22, 0.08, 0, 0.50, 0.34, mats.boucle, sofa);
    rbox(0.24, 0.46, 0.90, 0.08, -1.04, 0.44, 0, mats.boucle, sofa);
    rbox(0.24, 0.46, 0.90, 0.08, 1.04, 0.44, 0, mats.boucle, sofa);
    for (let i = -1; i <= 1; i++) {
      rbox(0.60, 0.18, 0.70, 0.065, i * 0.62, 0.37, -0.06, mats.boucleWarm, sofa, true, true, 4);
      const bc = rbox(0.58, 0.38, 0.18, 0.07, i * 0.62, 0.59, 0.18, mats.boucle, sofa, true, true, 4);
      bc.rotation.x = -0.18;
    }
    addPillow(0.42, 0.40, 0.16, -0.78, 0.57, 0.04, mats.sageLinen, sofa, -0.22, 0.38, 0.12);
    addPillow(0.36, 0.34, 0.15, -0.60, 0.54, 0.01, mats.boucleWarm, sofa, -0.15, 0.18, -0.08);
    addPillow(0.40, 0.38, 0.16, 0.76, 0.56, 0.04, mats.sageLinen, sofa, -0.22, -0.35, -0.10);
    rbox(0.27, 0.06, 0.46, 0.025, 1.04, 0.68, -0.05, mats.sageLinen, sofa);
    parent.add(sofa);
  }

  // Shared helper: living room core (rug, slim floating TV console, 75" OLED, coffee tables, optional armchair, dining set)
  function addLivingAndDining(parent, cfg) {
    const { sofaX, sofaZ, tableZ, showArmchair, diningX, diningZ } = cfg;
    // Generous full-size woven rug grounding the 323cm living room
    rbox(2.80, 0.016, 2.65, 0.006, sofaX, 0.009, (sofaZ + 5.15) / 2, mats.rug, parent, false, true, 2);
    addAO(sofaX, (sofaZ + 5.15) / 2, 2.95, 2.80, false, 0.004, 0.34, parent);
    addPlushSofa(sofaX, sofaZ, parent);

    if (showArmchair) {
      const ac = new THREE.Group();
      ac.position.set(5.48, 0, 6.26);
      ac.rotation.y = Math.PI / 2;
      addAO(5.48, 6.26, 1.00, 1.00, true, 0.018, 0.74, parent);
      rbox(0.70, 0.06, 0.70, 0.015, 0, 0.04, 0, mats.walnut, ac);
      rbox(0.82, 0.24, 0.80, 0.07, 0, 0.19, 0, mats.boucle, ac);
      rbox(0.82, 0.48, 0.20, 0.075, 0, 0.49, 0.30, mats.boucle, ac);
      rbox(0.17, 0.40, 0.80, 0.065, -0.325, 0.42, 0, mats.boucle, ac);
      rbox(0.17, 0.40, 0.80, 0.065, 0.325, 0.42, 0, mats.boucle, ac);
      rbox(0.49, 0.16, 0.58, 0.055, 0, 0.36, -0.04, mats.boucleWarm, ac);
      addPillow(0.34, 0.32, 0.13, 0, 0.54, 0.13, mats.sageLinen, ac, -0.2, 0, 0);
      parent.add(ac);
    }

    // Nesting travertine & walnut coffee tables
    addAO(sofaX - 0.10, tableZ, 1.24, 1.24, true, 0.018, 0.72, parent);
    addAO(sofaX + 0.46, tableZ - 0.16, 0.82, 0.82, true, 0.018, 0.65, parent);
    cyl(0.54, 0.52, 0.048, sofaX - 0.10, 0.36, tableZ, mats.marbleQuartz, parent, 40);
    cyl(0.24, 0.26, 0.34, sofaX - 0.10, 0.17, tableZ, mats.flutedOak, parent, 32);
    cyl(0.32, 0.32, 0.036, sofaX + 0.46, 0.43, tableZ - 0.16, mats.walnut, parent, 36);
    cyl(0.024, 0.024, 0.41, sofaX + 0.46, 0.21, tableZ - 0.16, mats.aluminumDark, parent, 14);
    cyl(0.15, 0.15, 0.014, sofaX + 0.46, 0.02, tableZ - 0.16, mats.aluminumDark, parent, 24);
    const vase = new THREE.Mesh(new THREE.LatheGeometry(vasePts, 24), mats.terracottaPot);
    vase.position.set(sofaX + 0.06, 0.384, tableZ - 0.06);
    vase.castShadow = true;
    parent.add(vase);

    // Slimmer Floating Walnut Media Console (32cm deep!) + 75" OLED TV
    addAO(3.82, 4.94, 2.50, 0.48, false, 0.005, 0.62, parent);
    rbox(2.36, 0.34, 0.32, 0.012, 3.82, 0.44, 4.94, mats.walnut, parent);
    rbox(2.38, 0.032, 0.34, 0.008, 3.82, 0.625, 4.94, mats.marbleQuartz, parent);
    box(2.22, 0.015, 0.015, 3.82, 0.268, 4.80, mats.ledWarm, parent, false, false);
    rbox(1.74, 0.99, 0.032, 0.008, 3.82, 1.38, 4.82, mats.aluminumDark, parent);
    box(1.68, 0.93, 0.01, 3.82, 1.38, 4.838, mats.tvScreen, parent, false, false);

    // Round Oak Dining Table + 6 Chairs + Brass Ring Chandelier
    addAO(diningX, diningZ, 1.72, 1.72, true, 0.005, 0.72, parent);
    cyl(0.65, 0.64, 0.044, diningX, 0.75, diningZ, mats.oak, parent, 44);
    cyl(0.18, 0.24, 0.73, diningX, 0.365, diningZ, mats.flutedOak, parent, 28);
    const dVase = new THREE.Mesh(new THREE.LatheGeometry(vasePts, 24), mats.terracottaPot);
    dVase.scale.set(1.2, 0.9, 1.2);
    dVase.position.set(diningX, 0.772, diningZ);
    parent.add(dVase);
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI * 2) / 6 + 0.2;
      const cx = diningX + Math.cos(a) * 0.90;
      const cz = diningZ + Math.sin(a) * 0.90;
      addChair(cx, cz, Math.atan2(diningX - cx, diningZ - cz), mats.boucle, mats.oak, parent);
    }
    const chGroup = new THREE.Group();
    chGroup.position.set(diningX, 2.18, diningZ);
    const chRing = new THREE.Mesh(new THREE.TorusGeometry(0.43, 0.018, 14, 44), mats.brushedBrass);
    chRing.rotation.x = Math.PI / 2;
    chGroup.add(chRing);
    const chGlow = new THREE.Mesh(new THREE.TorusGeometry(0.425, 0.011, 10, 44), mats.ledWarm);
    chGlow.rotation.x = Math.PI / 2;
    chGlow.position.y = -0.012;
    chGroup.add(chGlow);
    for (let i = 0; i < 3; i++) {
      const a = (i * Math.PI * 2) / 3;
      cyl(0.003, 0.003, 0.82, Math.cos(a) * 0.42, 0.41, Math.sin(a) * 0.42, mats.aluminumDark, chGroup, 6);
    }
    parent.add(chGroup);
  }

  // Shared helper: West-wall Sink Counter under the West Kitchen Window (X: 1.92..2.55)
  // Plus South counter (X: 2.55..5.35) + Tall Walnut Oven Tower (5.35..5.95) + French-Door Fridge (5.97..6.87)!
  function addLKitchenShell(parent, westStartZ, cooktopOnSouth = true) {
    const westLen = 11.57 - westStartZ;
    const westCenterZ = (westStartZ + 11.57) / 2;

    // 1) West base cabinets (X: 1.92..2.54) with Blum Gola profile
    box(0.62, 0.82, westLen, 2.23, 0.43, westCenterZ, mats.kitchenCabinet, parent);
    box(0.64, 0.032, westLen, 2.24, 0.85, westCenterZ, mats.aluminumDark, parent);
    const wPanels = Math.max(4, Math.round(westLen / 0.58));
    for (let i = 0; i < wPanels; i++) {
      const pz = westStartZ + (i + 0.5) * (westLen / wPanels);
      rbox(0.02, 0.38, westLen / wPanels - 0.008, 0.003, 2.545, 0.25, pz, mats.kitchenCabinet, parent, false, true, 2);
      rbox(0.02, 0.38, westLen / wPanels - 0.008, 0.003, 2.545, 0.645, pz, mats.kitchenCabinet, parent, false, true, 2);
    }

    // West Taj Mahal Quartz Countertop with ACTUAL RECESSED UNDERMOUNT SINK under West Window (Z: 10.09..10.81)!
    const sinkZ1 = 10.09, sinkZ2 = 10.81, sinkCz = 10.45;
    if (sinkZ1 - westStartZ > 0.05) {
      rbox(0.66, 0.045, sinkZ1 - westStartZ, 0.006, 2.25, 0.882, (westStartZ + sinkZ1) / 2, mats.marbleQuartz, parent);
    }
    rbox(0.66, 0.045, 11.57 - sinkZ2, 0.006, 2.25, 0.882, (sinkZ2 + 11.57) / 2, mats.marbleQuartz, parent);
    rbox(0.13, 0.045, sinkZ2 - sinkZ1, 0.005, 1.985, 0.882, sinkCz, mats.marbleQuartz, parent);
    rbox(0.11, 0.045, sinkZ2 - sinkZ1, 0.005, 2.525, 0.882, sinkCz, mats.marbleQuartz, parent);
    // Stainless undermount sink bowl + chrome drain + matte-black gooseneck faucet facing East!
    box(0.42, 0.015, 0.72, 2.26, 0.72, sinkCz, mats.stainless, parent);
    box(0.012, 0.17, 0.72, 2.05, 0.805, sinkCz, mats.stainless, parent);
    box(0.012, 0.17, 0.72, 2.47, 0.805, sinkCz, mats.stainless, parent);
    box(0.42, 0.17, 0.012, 2.26, 0.805, sinkZ1, mats.stainless, parent);
    box(0.42, 0.17, 0.012, 2.26, 0.805, sinkZ2, mats.stainless, parent);
    cyl(0.045, 0.045, 0.008, 2.26, 0.73, sinkCz, mats.chrome, parent, 16);
    addGooseneckFaucet(2.00, 0.90, sinkCz, Math.PI / 2, 0.34, 0.21, mats.aluminumDark, parent);

    // 2) South Counter Run (X: 2.54..5.35 -> 281cm) + Full-height Taj Mahal Backsplash & Upper Cabinets!
    const sLen = 2.81;
    const sCx = 2.54 + sLen / 2;
    box(sLen, 0.82, 0.62, sCx, 0.43, 11.25, mats.kitchenCabinet, parent);
    box(sLen, 0.032, 0.64, sCx, 0.85, 11.24, mats.aluminumDark, parent);
    rbox(sLen + 0.02, 0.045, 0.66, 0.006, sCx, 0.882, 11.23, mats.marbleQuartz, parent);
    for (let i = 0; i < 5; i++) {
      const cx = 2.54 + (i + 0.5) * (sLen / 5);
      rbox(sLen / 5 - 0.008, 0.38, 0.02, 0.003, cx, 0.25, 10.935, mats.kitchenCabinet, parent, false, true, 2);
      rbox(sLen / 5 - 0.008, 0.38, 0.02, 0.003, cx, 0.645, 10.935, mats.kitchenCabinet, parent, false, true, 2);
    }
    // Backsplash + upper cabinets + under-cabinet warm LED strip
    box(sLen + 0.62, 0.64, 0.024, 3.635, 1.22, 11.55, mats.marbleQuartz, parent, false, true);
    for (let i = 0; i < 6; i++) {
      const cx = 1.94 + (i + 0.5) * (3.40 / 6);
      rbox(3.40 / 6 - 0.006, 1.02, 0.36, 0.004, cx, 2.035, 11.38, mats.kitchenCabinet, parent);
    }
    box(3.30, 0.015, 0.02, 3.64, 1.515, 11.30, mats.ledWarm, parent, false, false);

    if (cooktopOnSouth) {
      // Flush 4-zone black glass induction cooktop on South counter (X=4.15)
      rbox(0.76, 0.014, 0.52, 0.004, 4.15, 0.912, 11.22, mats.blackGlass, parent);
      for (const [bx, bz] of [[3.96, 11.10], [4.34, 11.10], [3.96, 11.34], [4.34, 11.34]]) {
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.072, 0.084, 28), mats.chrome);
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(bx, 0.921, bz);
        parent.add(ring);
      }
    }

    // Tami 4 + Espresso machine styling along South counter
    rbox(0.24, 0.35, 0.30, 0.02, 2.95, 1.08, 11.36, mats.aluminumDark, parent);
    rbox(0.20, 0.09, 0.02, 0.005, 2.95, 1.20, 11.205, mats.blackGlass, parent);
    rbox(0.24, 0.30, 0.28, 0.015, 4.95, 1.055, 11.34, mats.stainless, parent);

    // 3) Tall Smoked-Walnut Built-in Oven/Microwave Tower (X: 5.35..5.95)
    rbox(0.595, 2.55, 0.64, 0.006, 5.65, 1.275, 11.24, mats.kitchenTallWalnut, parent);
    rbox(0.555, 0.56, 0.028, 0.006, 5.65, 1.18, 10.912, mats.ovenFront, parent);
    cyl(0.009, 0.009, 0.44, 5.65, 1.39, 10.875, mats.chrome, parent, 10).rotation.z = Math.PI / 2;
    rbox(0.555, 0.37, 0.028, 0.006, 5.65, 1.70, 10.912, mats.blackGlass, parent);

    // 4) Wide Stainless French-Door Fridge (X: 5.97..6.87)
    rbox(0.88, 1.88, 0.72, 0.016, 6.42, 0.94, 11.20, mats.stainless, parent);
    box(0.012, 1.86, 0.02, 6.42, 0.94, 10.836, mats.aluminumDark, parent);
    cyl(0.010, 0.010, 0.68, 6.35, 1.26, 10.81, mats.aluminumDark, parent, 10);
    cyl(0.010, 0.010, 0.68, 6.49, 1.26, 10.81, mats.aluminumDark, parent, 10);
    rbox(0.90, 0.64, 0.68, 0.006, 6.42, 2.23, 11.22, mats.kitchenTallWalnut, parent);
  }

  // Shared helper: 3 pendant lights above an island/peninsula
  function addPendants(xs, z, parent) {
    for (const px of xs) {
      cyl(0.004, 0.004, 0.72, px, 2.29, z, mats.aluminumDark, parent, 8);
      cyl(0.032, 0.032, 0.26, px, 1.88, z, mats.aluminumDark, parent, 18);
      cyl(0.033, 0.033, 0.022, px, 1.755, z, mats.brushedBrass, parent, 18);
      cyl(0.027, 0.027, 0.014, px, 1.738, z, mats.ledWarm, parent, 18);
    }
  }

  // =========================================================================
  // PUBLIC ZONE OPTION B — L-SHAPED KITCHEN + 90cm ISLAND (COMPROMISE SPLIT!)
  // Full 323cm living room + 95cm clear behind sofa + 90cm island + 107cm aisle + 65cm counter = 680cm
  // =========================================================================
  const livingOptB = new THREE.Group();
  livingOptB.name = 'living_kitchen_optB';
  livingOptB.visible = false;
  furnGroup.add(livingOptB);

  addLKitchenShell(livingOptB, 8.85, true);
  // Slim 90cm Island (215x90 cm: X=3.80..5.95, Z=8.95..9.85) with East & NE knee overhang
  addAO(4.875, 9.40, 2.45, 1.18, false, 0.005, 0.80, livingOptB);
  rbox(1.75, 0.87, 0.65, 0.01, 4.705, 0.435, 9.505, mats.flutedOak, livingOptB);
  rbox(2.16, 0.052, 0.90, 0.008, 4.875, 0.896, 9.40, mats.marbleQuartz, livingOptB);
  rbox(0.052, 0.91, 0.90, 0.008, 3.80, 0.455, 9.40, mats.marbleQuartz, livingOptB);
  // Wooden cutting board + fruit bowl styling
  rbox(0.38, 0.026, 0.26, 0.008, 4.35, 0.935, 9.40, mats.oak, livingOptB);
  const fBowlB = new THREE.Mesh(new THREE.LatheGeometry([
    new THREE.Vector2(0.0, 0.0), new THREE.Vector2(0.08, 0.0),
    new THREE.Vector2(0.145, 0.045), new THREE.Vector2(0.16, 0.095),
    new THREE.Vector2(0.148, 0.095), new THREE.Vector2(0.11, 0.03),
  ], 24), mats.ceramicWhite);
  fBowlB.position.set(4.92, 0.922, 9.35);
  fBowlB.castShadow = true;
  livingOptB.add(fBowlB);

  // 3 Sculpted Bar Stools cleanly at East end & NE corner (ZERO stools behind sofa!)
  addBarStool(6.18, 9.14, -Math.PI / 2, livingOptB);
  addBarStool(6.18, 9.66, -Math.PI / 2, livingOptB);
  addBarStool(5.58, 8.66, 0, livingOptB);
  addPendants([4.30, 4.88, 5.46], 9.40, livingOptB);

  addLivingAndDining(livingOptB, {
    sofaX: 3.82, sofaZ: 7.55, tableZ: 6.26, showArmchair: true, diningX: 7.55, diningZ: 7.05,
  });

  // =========================================================================
  // PUBLIC ZONE OPTION D — OPEN U-SHAPE / 90cm PENINSULA (COMPROMISE SPLIT!)
  // Full 323cm living room + 95cm clear behind sofa + 90cm peninsula + 107cm aisle + 65cm counter = 680cm
  // =========================================================================
  const livingOptD = new THREE.Group();
  livingOptD.name = 'living_kitchen_optD';
  livingOptD.visible = false;
  furnGroup.add(livingOptD);

  addLKitchenShell(livingOptD, 8.95, false);
  // Sculptural West-Anchored Peninsula (343x90 cm: X=1.92..5.35, Z=8.95..9.85) with cantilevered East & NE knee overhang!
  addAO(3.65, 9.40, 3.55, 1.18, false, 0.005, 0.78, livingOptD);
  rbox(2.96, 0.87, 0.65, 0.01, 3.44, 0.435, 9.505, mats.flutedOak, livingOptD);
  rbox(3.44, 0.052, 0.90, 0.008, 3.635, 0.896, 9.40, mats.marbleQuartz, livingOptD);
  // Sleek recessed brushed-steel support leg under outer East corner keeping full knee space open for stools
  cyl(0.022, 0.022, 0.87, 5.26, 0.435, 9.76, mats.aluminumDark, livingOptD, 14);
  // Flush 4-zone black glass induction cooktop right on the Peninsula!
  rbox(0.76, 0.014, 0.52, 0.004, 3.72, 0.925, 9.44, mats.blackGlass, livingOptD);
  for (const [bx, bz] of [[3.53, 9.32], [3.91, 9.32], [3.53, 9.56], [3.91, 9.56]]) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.072, 0.084, 28), mats.chrome);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(bx, 0.933, bz);
    livingOptD.add(ring);
  }
  rbox(0.38, 0.026, 0.26, 0.008, 2.86, 0.935, 9.40, mats.oak, livingOptD);

  // 3 Sculpted Bar Stools cleanly at East end & NE corner (past sofa's East edge X=4.98 -> ZERO stools behind sofa!)
  addBarStool(5.58, 9.14, -Math.PI / 2, livingOptD);
  addBarStool(5.58, 9.66, -Math.PI / 2, livingOptD);
  addBarStool(5.22, 8.66, 0, livingOptD);
  addPendants([3.10, 3.85, 4.60], 9.40, livingOptD);

  addLivingAndDining(livingOptD, {
    sofaX: 3.82, sofaZ: 7.55, tableZ: 6.26, showArmchair: true, diningX: 7.55, diningZ: 7.05,
  });

  // =========================================================================
  // MASTER BEDROOM OPTIONS 1 & 2 (WEST-WALL KING BED + EAST WARDROBE w/ TV!)
  // =========================================================================
  function buildWestMasterVariant(roomDepthM, isOpt2) {
    const g = new THREE.Group();
    g.visible = false;
    furnGroup.add(g);

    const zStart = 0.22;
    const zEnd = zStart + roomDepthM; // 3.09 (Opt 1) or 3.23 (Opt 2)
    const zCenter = (zStart + zEnd) / 2; // 1.655 or 1.725

    // 1) King Bed (180x204) rotated with low-profile headboard (91cm) flush below West Window sill (95cm)!
    addBed(1.26, zCenter, 1.80, 2.02, Math.PI / 2, true, g, 0.91);

    // 2) Symmetrical Floating Walnut Nightstands + Warm Brass Bedside Lamps (North & South of bed!)
    const nsW = isOpt2 ? 0.54 : 0.46;
    for (const nz of [zStart + nsW / 2 + 0.04, zEnd - nsW / 2 - 0.04]) {
      rbox(0.38, 0.22, nsW, 0.014, 0.44, 0.44, nz, mats.walnut, g);
      cyl(0.052, 0.064, 0.14, 0.42, 0.62, nz, mats.brushedBrass, g, 18);
      const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.115, 0.18, 20), mats.ledWarm);
      shade.position.set(0.42, 0.77, nz);
      g.add(shade);
    }

    // Plush woven wool rug grounding the bed & 119cm East walkway
    rbox(2.15, 0.014, Math.min(2.45, roomDepthM - 0.30), 0.005, 1.72, 0.008, zCenter, mats.rug, g, false, true, 2);

    // 3) Full Wall-to-Wall East Wardrobe (X: 3.49..4.09, Z: 0.22..zEnd -> 287cm or 301cm!)
    //    with a sleek RECESSED SMOKED-WALNUT TV NICHE + 55" OLED TV directly opposite the bed!
    const clX = 3.79, clW = 0.60, ch = 2.62;
    const nicheHalf = 0.68; // 136cm wide central TV niche (zCenter - 0.68 .. zCenter + 0.68)
    const sideLen = (roomDepthM - nicheHalf * 2) / 2;

    // North & South full-height wardrobe wings
    for (const [sz1, sz2] of [[zStart, zCenter - nicheHalf], [zCenter + nicheHalf, zEnd]]) {
      const len = sz2 - sz1;
      const cz = (sz1 + sz2) / 2;
      box(clW, ch, len, clX, ch / 2, cz, mats.closetFront, g);
      box(clW, 3.0 - ch, len, clX, ch + (3.0 - ch) / 2, cz, mats.wallInterior, g);
      const doors = Math.max(1, Math.round(len / 0.48));
      for (let i = 0; i < doors; i++) {
        const dz = sz1 + (i + 0.5) * (len / doors);
        rbox(0.02, ch - 0.02, len / doors - 0.006, 0.003, 3.482, ch / 2, dz, mats.closetFront, g, false, true, 2);
        cyl(0.006, 0.006, 0.82, 3.464, 1.24, dz + 0.04, mats.brushedBrass, g, 8);
      }
    }

    // Center TV Niche: Lower drawers (0..0.78m) + Upper cabinets (1.92..2.62m) + Fluted Walnut Back + 55" OLED TV!
    const nicheLen = nicheHalf * 2;
    box(clW, 0.78, nicheLen, clX, 0.39, zCenter, mats.closetFront, g);
    box(clW, 0.70, nicheLen, clX, 2.27, zCenter, mats.closetFront, g);
    box(clW, 3.0 - ch, nicheLen, clX, ch + (3.0 - ch) / 2, zCenter, mats.wallInterior, g);
    // Recessed smoked walnut TV surround
    box(0.06, 1.14, nicheLen, 3.88, 1.35, zCenter, mats.walnut, g);
    rbox(0.032, 0.68, 1.18, 0.008, 3.83, 1.35, zCenter, mats.aluminumDark, g);
    box(0.01, 0.63, 1.13, 3.81, 1.35, zCenter, mats.tvScreen, g, false, false);
    // Warm recessed LED strip inside TV niche
    box(0.02, 0.015, nicheLen - 0.06, 3.74, 1.90, zCenter, mats.ledWarm, g, false, false);
    // Lower & upper niche door reveals
    for (let i = 0; i < 3; i++) {
      const dz = (zCenter - nicheHalf) + (i + 0.5) * (nicheLen / 3);
      rbox(0.02, 0.36, nicheLen / 3 - 0.006, 0.003, 3.482, 0.21, dz, mats.closetFront, g, false, true, 2);
      rbox(0.02, 0.36, nicheLen / 3 - 0.006, 0.003, 3.482, 0.58, dz, mats.closetFront, g, false, true, 2);
      rbox(0.02, 0.68, nicheLen / 3 - 0.006, 0.003, 3.482, 2.27, dz, mats.closetFront, g, false, true, 2);
    }

    // 4) BONUS Entry Foyer Wardrobe (132x50 cm: X=2.98..4.30, Z=4.17..4.67, facing North!)
    const fW = 1.32, fD = 0.50, fCx = 3.64, fCz = 4.42;
    box(fW, ch, fD, fCx, ch / 2, fCz, mats.closetFront, g);
    box(fW, 3.0 - ch, fD, fCx, ch + (3.0 - ch) / 2, fCz, mats.wallInterior, g);
    for (let i = 0; i < 3; i++) {
      const dx = 2.98 + (i + 0.5) * (fW / 3);
      rbox(fW / 3 - 0.006, ch - 0.02, 0.02, 0.003, dx, ch / 2, 4.162, mats.closetFront, g, false, true, 2);
      cyl(0.006, 0.006, 0.82, dx + 0.04, 1.24, 4.144, mats.brushedBrass, g, 8);
    }

    // Framed botanical wall art on South partition wall
    addWallArt(1.45, 1.56, zEnd - 0.02, 0.85, 0.65, Math.PI, mats.artBotanical, g);

    // 5) Master Bath Shower Glass Screen (standard Z: 3.21..4.32 for Opt 1, or shifted +14cm Z: 3.35..4.34 for Opt 2!)
    const glassZ1 = isOpt2 ? 3.35 : 3.21;
    const glassZ2 = isOpt2 ? 4.34 : 4.32;
    const glassLen = glassZ2 - glassZ1;
    const glassCz = (glassZ1 + glassZ2) / 2;
    box(0.014, 2.18, glassLen, 1.12, 1.09, glassCz, mats.glassClear, g, false, false);
    box(0.025, 2.18, 0.025, 1.12, 1.09, glassZ1, mats.aluminumDark, g);
    box(0.025, 2.18, 0.025, 1.12, 1.09, glassZ2, mats.aluminumDark, g);

    void sideLen;
    return g;
  }

  const masterOpt1 = buildWestMasterVariant(2.87, false);
  masterOpt1.name = 'master_opt1_west_bed';
  const masterOpt2 = buildWestMasterVariant(3.01, true);
  masterOpt2.name = 'master_opt2_west_bed_plus14';

  return {
    livingOptB,
    livingOptD,
    masterOpt1,
    masterOpt2,
  };
}
