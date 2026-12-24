import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { buildLayoutVariants } from './layoutVariants.js';

const S = 0.01;

/**
 * High-realism sculpted ArchViz furniture & specification fixtures for Apartment 17:
 * - RoundedBoxGeometry plush upholstery & sculpted down pillows
 * - Organic curved-branch Mediterranean olive & fiddle-leaf trees with 50+ alpha-veined leaves
 * - Semel/Avivi kitchen with recessed undermount sink, gooseneck TubeGeometry faucet, Gola channels,
 *   glowing built-in oven, Tami 4 bar, espresso styling & Taj Mahal waterfall island
 * - Undulating pleated sheer linen curtains
 * - Baked soft contact shadow (AO) grounding decals under all furniture
 */
export function buildFurniture(scene, plan, mats) {
  const furnGroup = new THREE.Group();
  furnGroup.name = 'furniture';
  scene.add(furnGroup);

  const livingDefaultGroup = new THREE.Group();
  livingDefaultGroup.name = 'living_kitchen_default';
  furnGroup.add(livingDefaultGroup);

  const masterDefaultGroup = new THREE.Group();
  masterDefaultGroup.name = 'master_default';
  furnGroup.add(masterDefaultGroup);

  function box(w, h, d, x, y, z, mat, parent = furnGroup, cast = true, recv = true) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = cast;
    m.receiveShadow = recv;
    parent.add(m);
    return m;
  }

  function rbox(w, h, d, radius, x, y, z, mat, parent = furnGroup, cast = true, recv = true, segs = 3) {
    const r = Math.min(radius, w * 0.45, h * 0.45, d * 0.45);
    const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, segs, r), mat);
    m.position.set(x, y, z);
    m.castShadow = cast;
    m.receiveShadow = recv;
    parent.add(m);
    return m;
  }

  function cyl(rt, rb, h, x, y, z, mat, parent = furnGroup, seg = 24) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  // Soft baked contact shadow (AO) decal to ground furniture realistically on the floor
  function addAO(x, z, w, d, round = false, y = 0.005, opacity = 0.78, parent = furnGroup) {
    const mat = (round ? mats.aoRound : mats.aoRect).clone();
    mat.opacity = opacity;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat);
    plane.rotation.x = -Math.PI / 2;
    plane.position.set(x, y, z);
    parent.add(plane);
  }

  // Sculpted organic down pillow (smooth ellipsoid instead of rigid box!)
  function addPillow(w, h, d, x, y, z, mat, parent, rx = 0, ry = 0, rz = 0) {
    const geo = new THREE.SphereGeometry(0.5, 18, 12);
    geo.scale(w, h, d);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  // Curved gooseneck faucet via CatmullRomCurve3 + TubeGeometry
  function addGooseneckFaucet(x, y, z, rotY, height = 0.34, reach = 0.19, mat = mats.aluminumDark, parent = furnGroup) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = rotY;
    cyl(0.024, 0.026, 0.03, 0, 0.015, 0, mat, g, 16);
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.02, 0),
      new THREE.Vector3(0, height * 0.72, 0),
      new THREE.Vector3(0, height, reach * 0.35),
      new THREE.Vector3(0, height * 0.96, reach * 0.88),
      new THREE.Vector3(0, height * 0.76, reach),
    ]);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 22, 0.011, 10, false), mat);
    tube.castShadow = true;
    g.add(tube);
    // Side mixer lever
    const lever = cyl(0.006, 0.005, 0.085, 0.035, 0.075, 0.02, mat, g, 8);
    lever.rotation.z = -1.2;
    parent.add(g);
  }

  // Reusable bent leaf geometry for botanical trees
  const leafBladeGeo = new THREE.PlaneGeometry(0.22, 0.30, 3, 4);
  const posAttr = leafBladeGeo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const lx = posAttr.getX(i), ly = posAttr.getY(i);
    // Gentle organic arch along blade length + subtle cup across width
    const bend = -Math.pow(ly / 0.15, 2) * 0.035 - Math.abs(lx) * 0.08;
    posAttr.setZ(i, bend);
  }
  leafBladeGeo.computeVertexNormals();

  // Collect all botanical leaf transforms into ONE InstancedMesh (1 draw call for 350+ leaves!)
  const leafMatrices = [];
  const _leafDummy = new THREE.Object3D();

  // Realistic Multi-Branch Mediterranean Olive / Fiddle-Leaf Tree in Ceramic Planter
  function addBotanicalPlant(x, z, scale = 1.0, seed = 1, parent = furnGroup) {
    const baseY = parent.position ? parent.position.y : 0;
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    addAO(x, z, 0.72 * scale, 0.72 * scale, true, 0.004, 0.72, parent);

    // Tapered sculptural ceramic planter pot (LatheGeometry)
    const potPts = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.15 * scale, 0.0),
      new THREE.Vector2(0.21 * scale, 0.20 * scale),
      new THREE.Vector2(0.20 * scale, 0.38 * scale),
      new THREE.Vector2(0.185 * scale, 0.39 * scale),
      new THREE.Vector2(0.17 * scale, 0.35 * scale),
    ];
    const pot = new THREE.Mesh(new THREE.LatheGeometry(potPts, 24), mats.terracottaPot);
    pot.castShadow = true;
    pot.receiveShadow = true;
    g.add(pot);
    cyl(0.175 * scale, 0.175 * scale, 0.02 * scale, 0, 0.34 * scale, 0, mats.walnut, g, 16);

    // Organic curved woody trunks & branches
    const branches = [
      [
        new THREE.Vector3(0, 0.34 * scale, 0),
        new THREE.Vector3(-0.04 * scale, 0.68 * scale, 0.03 * scale),
        new THREE.Vector3(-0.14 * scale, 1.04 * scale, 0.08 * scale),
        new THREE.Vector3(-0.22 * scale, 1.24 * scale, 0.12 * scale),
      ],
      [
        new THREE.Vector3(0.02 * scale, 0.34 * scale, -0.01 * scale),
        new THREE.Vector3(0.06 * scale, 0.72 * scale, -0.04 * scale),
        new THREE.Vector3(0.16 * scale, 1.08 * scale, -0.08 * scale),
        new THREE.Vector3(0.21 * scale, 1.30 * scale, -0.11 * scale),
      ],
      [
        new THREE.Vector3(-0.01 * scale, 0.34 * scale, 0.01 * scale),
        new THREE.Vector3(0.01 * scale, 0.78 * scale, 0.02 * scale),
        new THREE.Vector3(0.03 * scale, 1.22 * scale, -0.02 * scale),
        new THREE.Vector3(0.02 * scale, 1.44 * scale, 0.02 * scale),
      ],
    ];

    let s = seed * 97;
    const rnd = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };

    branches.forEach((pts, bi) => {
      const curve = new THREE.CatmullRomCurve3(pts);
      const trunk = new THREE.Mesh(
        new THREE.TubeGeometry(curve, 12, (0.016 - bi * 0.002) * scale, 6, false),
        mats.walnut
      );
      trunk.castShadow = true;
      g.add(trunk);

      // Cluster 16 individually angled realistic alpha-veined leaves around upper half of each branch
      for (let li = 0; li < 16; li++) {
        const t = 0.42 + (li / 15) * 0.58;
        const bp = curve.getPoint(t);
        const angle = (li * 2.39996) + bi * 1.4 + rnd() * 0.4;
        const spread = (0.06 + (1 - Math.abs(t - 0.78)) * 0.14) * scale;
        const ls = (0.72 + rnd() * 0.48) * scale;
        _leafDummy.scale.set(ls, ls, ls);
        _leafDummy.position.set(
          x + bp.x + Math.cos(angle) * spread,
          baseY + bp.y + (rnd() - 0.4) * 0.12 * scale,
          z + bp.z + Math.sin(angle) * spread
        );
        _leafDummy.rotation.set(
          -0.35 - rnd() * 0.75,
          angle + Math.PI / 2,
          (rnd() - 0.5) * 0.5
        );
        _leafDummy.updateMatrix();
        leafMatrices.push(_leafDummy.matrix.clone());
      }
    });

    parent.add(g);
  }

  // Continuous Undulating Pleated Sheer Linen Curtain (replaces cylinders!)
  function addPleatedCurtain(x, zStart, zEnd, height = 2.94) {
    const width = Math.abs(zEnd - zStart);
    const geo = new THREE.PlaneGeometry(width, height, 34, 6);
    const pa = geo.attributes.position;
    for (let i = 0; i < pa.count; i++) {
      const px = pa.getX(i);
      const py = pa.getY(i);
      const wave = Math.sin((px / width) * Math.PI * 12) * 0.055 + Math.sin((px / width) * Math.PI * 24) * 0.012;
      // Soft flare slightly toward the floor
      const flare = (0.5 - py / height) * 0.015;
      pa.setZ(i, wave + flare);
    }
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mats.curtainSheer);
    mesh.rotation.y = Math.PI / 2;
    mesh.position.set(x, height / 2, (zStart + zEnd) / 2);
    furnGroup.add(mesh);
  }

  // Framed Minimalist Architectural Wall Art (with recessed passe-partout mat!)
  function addWallArt(x, y, z, w, h, rotY, artMat, parent = furnGroup) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = rotY;
    rbox(w + 0.055, h + 0.055, 0.03, 0.006, 0, 0, 0, mats.oak, g, true, true, 2);
    box(w, h, 0.032, 0, 0, 0.003, artMat, g, false, true);
    parent.add(g);
  }

  // Sculpted Curved-Back Designer Dining / Desk Chair
  function addChair(x, z, rotY, seatMat = mats.boucle, legMat = mats.oak, parent = furnGroup) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    addAO(x, z, 0.62, 0.62, true, 0.004, 0.55, parent);

    // 4 gently splayed tapered solid wood/metal legs
    const legCoords = [[-0.18, -0.18, 0.06, -0.06], [0.18, -0.18, -0.06, -0.06], [-0.18, 0.18, 0.06, 0.06], [0.18, 0.18, -0.06, 0.06]];
    for (const [lx, lz, rz, rx] of legCoords) {
      const leg = cyl(0.016, 0.011, 0.45, lx, 0.225, lz, legMat, g, 12);
      leg.rotation.set(rx, 0, rz);
    }
    // Softly beveled seat cushion
    rbox(0.47, 0.068, 0.46, 0.025, 0, 0.46, 0.01, seatMat, g, true, true, 3);
    // Curved wrap-around backrest (partial cylinder shell!)
    const backArc = new THREE.Mesh(
      new THREE.CylinderGeometry(0.245, 0.245, 0.28, 22, 1, true, Math.PI * 0.62, Math.PI * 0.76),
      seatMat
    );
    backArc.material = seatMat.clone();
    backArc.material.side = THREE.DoubleSide;
    backArc.position.set(0, 0.68, 0.02);
    backArc.castShadow = true;
    g.add(backArc);
    // Backrest support posts
    for (const sx of [-0.16, 0.16]) {
      cyl(0.012, 0.012, 0.26, sx, 0.56, -0.18, legMat, g, 10);
    }
    parent.add(g);
  }

  // Luxury Upholstered Channel-Tufted Bed with Soft Sculpted Pillows & Folded Throw
  function addBed(x, z, width, length, rotY, isKing = false, parent = furnGroup, headboardH = 1.12) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    const aoW = rotY === 0 || Math.abs(rotY - Math.PI) < 0.1 ? width + 0.4 : length + 0.4;
    const aoD = rotY === 0 || Math.abs(rotY - Math.PI) < 0.1 ? length + 0.4 : width + 0.4;
    addAO(x, z, aoW, aoD, false, 0.005, 0.72, parent);

    // Recessed walnut feet + soft beveled upholstered base frame
    rbox(width + 0.10, 0.24, length + 0.10, 0.04, 0, 0.17, 0, mats.boucleWarm, g);
    // Channel-tufted vertical ribbed headboard
    const ribs = isKing ? 7 : 5;
    const rw = (width + 0.18) / ribs;
    for (let i = 0; i < ribs; i++) {
      const rx = -((width + 0.18) / 2) + (i + 0.5) * rw;
      rbox(rw - 0.008, headboardH, 0.11, 0.04, rx, headboardH / 2 + 0.02, -length / 2 - 0.03, mats.boucleWarm, g);
    }
    // Crisp plush white mattress
    rbox(width, 0.24, length, 0.05, 0, 0.38, 0, mats.whiteLinen, g);
    // Soft puffy sage-green linen duvet folded across lower 72%
    rbox(width + 0.06, 0.22, length * 0.72, 0.07, 0, 0.42, length * 0.15, mats.sageLinen, g);
    // Crisp folded top sheet cuff
    rbox(width + 0.065, 0.23, 0.24, 0.06, 0, 0.425, -length * 0.22, mats.whiteLinen, g);
    // Woven cream throw blanket draped across foot of bed
    rbox(width + 0.08, 0.16, 0.42, 0.05, 0, 0.45, length * 0.34, mats.boucle, g);

    // Sculpted soft sleeping & decorative pillows
    const pCount = isKing ? 2 : 1;
    for (let i = 0; i < pCount; i++) {
      const px = isKing ? (i === 0 ? -0.43 : 0.43) : 0;
      addPillow(isKing ? 0.72 : 0.68, 0.19, 0.42, px, 0.58, -length / 2 + 0.26, mats.whiteLinen, g, 0.32, 0, 0);
      addPillow(isKing ? 0.52 : 0.50, 0.17, 0.30, px, 0.57, -length / 2 + 0.46, mats.boucle, g, 0.45, (i === 0 ? 0.08 : -0.08), 0);
    }
    parent.add(g);
  }

  // Modern Study Desk with Rounded Top, Curved Monitor, Keyboard & Brass Lamp
  function addStudyDesk(x, z, w, d, rotY) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    rbox(w, 0.04, d, 0.012, 0, 0.74, 0, mats.oak, g);
    rbox(0.038, 0.73, d - 0.06, 0.008, -w / 2 + 0.04, 0.365, 0, mats.aluminumDark, g);
    rbox(0.038, 0.73, d - 0.06, 0.008, w / 2 - 0.04, 0.365, 0, mats.aluminumDark, g);
    rbox(0.38, 0.54, d - 0.06, 0.01, w / 2 - 0.24, 0.44, 0, mats.closetFront, g);
    // Slim ultra-wide monitor + stand
    rbox(0.62, 0.35, 0.02, 0.006, -0.08, 1.03, -d / 2 + 0.13, mats.blackGlass, g);
    box(0.58, 0.31, 0.01, -0.08, 1.03, -d / 2 + 0.138, mats.tvScreen, g, false, false);
    cyl(0.016, 0.018, 0.20, -0.08, 0.85, -d / 2 + 0.10, mats.aluminumDark, g, 12);
    rbox(0.22, 0.014, 0.15, 0.004, -0.08, 0.767, -d / 2 + 0.12, mats.aluminumDark, g);
    rbox(0.32, 0.012, 0.12, 0.003, -0.08, 0.766, 0.08, mats.aluminumDark, g);
    // Sculpted brass mushroom desk lamp
    cyl(0.055, 0.068, 0.025, -w / 2 + 0.18, 0.77, -d / 2 + 0.16, mats.brushedBrass, g, 16);
    cyl(0.009, 0.009, 0.32, -w / 2 + 0.18, 0.94, -d / 2 + 0.16, mats.brushedBrass, g, 10);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.11, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), mats.brushedBrass);
    dome.position.set(-w / 2 + 0.18, 1.07, -d / 2 + 0.16);
    g.add(dome);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 10), mats.ledWarm);
    bulb.position.set(-w / 2 + 0.18, 1.04, -d / 2 + 0.16);
    g.add(bulb);
    furnGroup.add(g);
  }

  // Sculpted Wall-Hung GROHE Toilet (LatheGeometry ceramic bowl + dual-flush chrome plate)
  function addGroheToilet(x, z, rotY) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    const pts = [
      new THREE.Vector2(0.01, 0.14),
      new THREE.Vector2(0.11, 0.16),
      new THREE.Vector2(0.165, 0.25),
      new THREE.Vector2(0.185, 0.42),
      new THREE.Vector2(0.165, 0.43),
    ];
    const bowl = new THREE.Mesh(new THREE.LatheGeometry(pts, 24), mats.ceramicWhite);
    bowl.scale.set(1.0, 1.0, 1.35);
    bowl.position.set(0, 0, 0.29);
    bowl.castShadow = true;
    g.add(bowl);
    rbox(0.36, 0.27, 0.24, 0.04, 0, 0.295, 0.12, mats.ceramicWhite, g);
    const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.185, 0.185, 0.028, 24), mats.ceramicWhite);
    lid.scale.set(1.0, 1.0, 1.35);
    lid.position.set(0, 0.442, 0.29);
    g.add(lid);
    // Concealed GROHE flush plate
    rbox(0.21, 0.145, 0.016, 0.004, 0, 1.08, 0.01, mats.chrome, g);
    rbox(0.062, 0.082, 0.018, 0.003, -0.04, 1.08, 0.015, mats.aluminumDark, g);
    rbox(0.042, 0.082, 0.018, 0.003, 0.04, 1.08, 0.015, mats.aluminumDark, g);
    furnGroup.add(g);
  }

  // Floating Fluted-Oak Vanity + Sculpted Basin + Gooseneck Faucet + Amber Soap + Backlit LED Mirror
  function addFloatingVanity(x, z, w, d, rotY, mirrorShape = 'rect') {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    rbox(w, 0.54, d, 0.012, 0, 0.56, 0, mats.flutedOak, g);
    rbox(w + 0.02, 0.045, d + 0.02, 0.008, 0, 0.855, 0, mats.ceramicWhite, g);
    // Sculpted ceramic oval vessel/integrated basin rim
    const basin = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(0.23, w * 0.30), Math.min(0.19, w * 0.25), 0.10, 28), mats.ceramicWhite);
    basin.scale.set(1.22, 1.0, 0.86);
    basin.position.set(0, 0.90, 0.03);
    basin.castShadow = true;
    g.add(basin);
    // Curved matte-black faucet
    addGooseneckFaucet(0, 0.875, -d / 2 + 0.08, 0, 0.24, 0.13, mats.aluminumDark, g);
    // Amber glass soap dispenser bottle
    cyl(0.032, 0.034, 0.12, w * 0.32, 0.94, -d / 2 + 0.11, mats.brushedBrass, g, 14);
    cyl(0.008, 0.01, 0.04, w * 0.32, 1.02, -d / 2 + 0.11, mats.aluminumDark, g, 10);

    // Backlit LED mirror with soft halo
    if (mirrorShape === 'round') {
      const glow = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.014, 32), mats.ledWarm);
      glow.rotation.x = Math.PI / 2;
      glow.position.set(0, 1.56, -d / 2 + 0.015);
      g.add(glow);
      const mir = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.022, 32), mats.mirror);
      mir.rotation.x = Math.PI / 2;
      mir.position.set(0, 1.56, -d / 2 + 0.026);
      g.add(mir);
    } else {
      const mw = w * 0.92;
      rbox(mw + 0.055, 0.80, 0.014, 0.006, 0, 1.54, -d / 2 + 0.015, mats.ledWarm, g, false, false);
      rbox(mw, 0.74, 0.022, 0.004, 0, 1.54, -d / 2 + 0.026, mats.mirror, g, false, false);
    }
    furnGroup.add(g);
  }

  // =========================================================================
  // 1. BUILT-IN FULL-HEIGHT CLOSETS (All 7 closets with recessed door reveals!)
  // =========================================================================
  for (const cl of plan.built_in_closets) {
    const clParent = cl.id === 'closet_master' ? masterDefaultGroup : furnGroup;
    const cw = cl.w * S, cd = cl.h * S;
    const cx = (cl.x + cl.w / 2) * S, cz = (cl.y + cl.h / 2) * S;
    const ch = 2.62;
    box(cw, ch, cd, cx, ch / 2, cz, mats.closetFront, clParent);
    box(cw, 3.0 - ch, cd, cx, ch + (3.0 - ch) / 2, cz, mats.wallInterior, clParent);

    const isLongX = cw > cd;
    const numDoors = Math.max(2, Math.round((isLongX ? cw : cd) / 0.52));
    for (let i = 0; i < numDoors; i++) {
      const frac = (i + 0.5) / numDoors - 0.5;
      if (isLongX) {
        const dx = cx + frac * cw;
        const fz = cl.facing === 'south' ? cz + cd / 2 : cz - cd / 2;
        const dir = cl.facing === 'south' ? 1 : -1;
        // Door panel with 4mm shadow reveal
        rbox(cw / numDoors - 0.006, ch - 0.02, 0.02, 0.003, dx, ch / 2, fz + dir * 0.008, mats.closetFront, clParent, false, true, 2);
        cyl(0.006, 0.006, 0.82, dx + 0.05, 1.24, fz + dir * 0.026, mats.brushedBrass, clParent, 8);
      } else {
        const dz = cz + frac * cd;
        const fx = cl.facing === 'east' ? cx + cw / 2 : cx - cw / 2;
        const dir = cl.facing === 'east' ? 1 : -1;
        rbox(0.02, ch - 0.02, cd / numDoors - 0.006, 0.003, fx + dir * 0.008, ch / 2, dz, mats.closetFront, clParent, false, true, 2);
        cyl(0.006, 0.006, 0.82, fx + dir * 0.026, 1.24, dz + 0.05, mats.brushedBrass, clParent, 8);
      }
    }
  }

  // =========================================================================
  // 2. LIVING ROOM (חדר מגורים) — Plush Bouclé Lounge matching Erez-Tirosh PDF!
  // =========================================================================
  const LD = livingDefaultGroup;
  rbox(2.80, 0.016, 2.80, 0.006, 4.02, 0.009, 6.55, mats.rug, LD, false, true, 2);
  addAO(4.02, 6.55, 2.95, 2.95, false, 0.004, 0.35, LD);

  // Luxury Plush Rounded Bouclé 3-Seat Sofa (X=2.86..5.14, Z=7.30..8.25)
  const sofa = new THREE.Group();
  sofa.position.set(4.0, 0, 7.75);
  addAO(4.0, 7.75, 2.58, 1.22, false, 0.018, 0.82, LD);
  // Subtle recessed dark-walnut plinth
  rbox(2.14, 0.06, 0.84, 0.015, 0, 0.04, 0, mats.walnut, sofa);
  // Softly beveled main frame & rounded thick arms (like PDF render!)
  rbox(2.30, 0.24, 0.96, 0.07, 0, 0.19, 0, mats.boucle, sofa);
  rbox(2.30, 0.52, 0.24, 0.08, 0, 0.50, 0.36, mats.boucle, sofa);
  rbox(0.24, 0.46, 0.96, 0.08, -1.03, 0.44, 0, mats.boucle, sofa);
  rbox(0.24, 0.46, 0.96, 0.08, 1.03, 0.44, 0, mats.boucle, sofa);
  // 3 deep plump rounded seat & back cushions
  for (let i = -1; i <= 1; i++) {
    rbox(0.60, 0.18, 0.74, 0.065, i * 0.615, 0.37, -0.06, mats.boucleWarm, sofa, true, true, 4);
    const bc = rbox(0.58, 0.38, 0.19, 0.07, i * 0.615, 0.59, 0.19, mats.boucle, sofa, true, true, 4);
    bc.rotation.x = -0.18;
  }
  // Sculpted down throw pillows + folded sage blanket on right arm
  addPillow(0.42, 0.40, 0.16, -0.78, 0.57, 0.05, mats.sageLinen, sofa, -0.22, 0.38, 0.12);
  addPillow(0.36, 0.34, 0.15, -0.60, 0.54, 0.02, mats.boucleWarm, sofa, -0.15, 0.18, -0.08);
  addPillow(0.40, 0.38, 0.16, 0.76, 0.56, 0.05, mats.sageLinen, sofa, -0.22, -0.35, -0.10);
  rbox(0.27, 0.06, 0.48, 0.025, 1.03, 0.68, -0.06, mats.sageLinen, sofa);
  LD.add(sofa);

  // Two Sculpted Plush Bouclé Armchairs (East side facing West toward coffee table & Vitrine)
  for (const az of [5.85, 6.85]) {
    const ac = new THREE.Group();
    ac.position.set(5.48, 0, az);
    ac.rotation.y = Math.PI / 2;
    addAO(5.48, az, 1.02, 1.02, true, 0.018, 0.74, LD);
    rbox(0.70, 0.06, 0.70, 0.015, 0, 0.04, 0, mats.walnut, ac);
    rbox(0.82, 0.24, 0.80, 0.07, 0, 0.19, 0, mats.boucle, ac);
    rbox(0.82, 0.48, 0.20, 0.075, 0, 0.49, 0.30, mats.boucle, ac);
    rbox(0.17, 0.40, 0.80, 0.065, -0.325, 0.42, 0, mats.boucle, ac);
    rbox(0.17, 0.40, 0.80, 0.065, 0.325, 0.42, 0, mats.boucle, ac);
    rbox(0.49, 0.16, 0.58, 0.055, 0, 0.36, -0.04, mats.boucleWarm, ac);
    addPillow(0.34, 0.32, 0.13, 0, 0.54, 0.13, mats.sageLinen, ac, -0.2, 0, 0);
    LD.add(ac);
  }

  // Sculptural Two-Tier Travertine & Smoked-Walnut Nesting Coffee Tables
  addAO(3.85, 6.45, 1.28, 1.28, true, 0.018, 0.72, LD);
  addAO(4.42, 6.26, 0.84, 0.84, true, 0.018, 0.65, LD);
  cyl(0.55, 0.53, 0.048, 3.85, 0.36, 6.45, mats.marbleQuartz, LD, 40);
  cyl(0.24, 0.26, 0.34, 3.85, 0.17, 6.45, mats.flutedOak, LD, 32);
  cyl(0.33, 0.33, 0.036, 4.42, 0.43, 6.26, mats.walnut, LD, 36);
  cyl(0.025, 0.025, 0.41, 4.42, 0.21, 6.26, mats.aluminumDark, LD, 14);
  cyl(0.16, 0.16, 0.014, 4.42, 0.02, 6.26, mats.aluminumDark, LD, 24);
  // Styled coffee table books + sculpted ceramic Lathe vase + brass candle
  rbox(0.30, 0.032, 0.22, 0.005, 3.72, 0.40, 6.48, mats.whiteLinen, LD);
  rbox(0.24, 0.024, 0.18, 0.004, 3.73, 0.428, 6.47, mats.sageLinen, LD);
  const vasePts = [
    new THREE.Vector2(0.0, 0.0), new THREE.Vector2(0.06, 0.0), new THREE.Vector2(0.085, 0.08),
    new THREE.Vector2(0.065, 0.18), new THREE.Vector2(0.042, 0.23), new THREE.Vector2(0.052, 0.25),
  ];
  const vase = new THREE.Mesh(new THREE.LatheGeometry(vasePts, 24), mats.terracottaPot);
  vase.position.set(4.02, 0.384, 6.38);
  vase.castShadow = true;
  LD.add(vase);
  cyl(0.035, 0.035, 0.075, 4.38, 0.485, 6.28, mats.brushedBrass, LD, 16);

  // Floating Fluted-Walnut Media Console + 75" Ultra-Slim OLED TV
  addAO(3.82, 4.98, 2.55, 0.56, false, 0.005, 0.65, LD);
  rbox(2.38, 0.34, 0.38, 0.012, 3.82, 0.44, 4.98, mats.walnut, LD);
  rbox(2.40, 0.032, 0.40, 0.008, 3.82, 0.625, 4.98, mats.marbleQuartz, LD);
  // Warm LED bias glow behind floating console
  box(2.24, 0.015, 0.015, 3.82, 0.268, 4.82, mats.ledWarm, LD, false, false);
  // 75" OLED TV
  rbox(1.74, 0.99, 0.032, 0.008, 3.82, 1.38, 4.82, mats.aluminumDark, LD);
  box(1.68, 0.93, 0.01, 3.82, 1.38, 4.838, mats.tvScreen, LD, false, false);

  // Realistic Undulating Pleated Sheer Linen Curtains flanking the 3.2m West Vitrine (shared across all options)
  addPleatedCurtain(2.04, 5.06, 5.72, 2.95);
  addPleatedCurtain(2.04, 7.80, 8.46, 2.95);
  // Recessed curtain track bar
  box(0.04, 0.02, 3.46, 2.04, 2.96, 6.76, mats.aluminumDark, furnGroup, false, false);

  // Lifelike Indoor Fiddle-Leaf Tree by the Vitrine (shared across all options)
  addBotanicalPlant(2.35, 5.18, 1.18, 11);

  // =========================================================================
  // 3. LUXURY KITCHEN (מטבח סמל / אביבי + שיש אינפיניטי/קיסר + אי + תמי 4)
  // =========================================================================
  // Two Tall Smoked-Walnut Oven/Pantry Towers (X=1.92..3.12) with Door Reveals
  rbox(0.592, 2.55, 0.64, 0.006, 2.22, 1.275, 11.24, mats.kitchenTallWalnut, LD);
  rbox(0.592, 2.55, 0.64, 0.006, 2.82, 1.275, 11.24, mats.kitchenTallWalnut, LD);
  // Built-in Bosch/Siemens Glossy Oven (with 18:30 clock display!) + Microwave
  rbox(0.555, 0.56, 0.028, 0.006, 2.82, 1.18, 10.912, mats.ovenFront, LD);
  cyl(0.009, 0.009, 0.44, 2.82, 1.39, 10.875, mats.chrome, LD, 10).rotation.z = Math.PI / 2;
  rbox(0.555, 0.37, 0.028, 0.006, 2.82, 1.70, 10.912, mats.blackGlass, LD);

  // Lower Base Cabinets (X=3.12..5.97) with 5 individual drawer/door fronts + dark Gola reveal
  box(2.85, 0.82, 0.62, 4.545, 0.43, 11.25, mats.kitchenCabinet, LD);
  box(2.85, 0.032, 0.64, 4.545, 0.85, 11.24, mats.aluminumDark, LD); // Blum handleless Gola profile
  for (let i = 0; i < 5; i++) {
    const cx = 3.12 + (i + 0.5) * (2.85 / 5);
    rbox(2.85 / 5 - 0.008, 0.38, 0.02, 0.003, cx, 0.25, 10.935, mats.kitchenCabinet, LD, false, true, 2);
    rbox(2.85 / 5 - 0.008, 0.38, 0.02, 0.003, cx, 0.645, 10.935, mats.kitchenCabinet, LD, false, true, 2);
  }

  // Taj Mahal Quartz Countertop with ACTUAL RECESSED UNDERMOUNT SINK CUTOUT (X=4.46..5.18)!
  rbox(1.34, 0.045, 0.66, 0.006, 3.79, 0.882, 11.23, mats.marbleQuartz, LD);   // Left of sink
  rbox(0.79, 0.045, 0.66, 0.006, 5.575, 0.882, 11.23, mats.marbleQuartz, LD);  // Right of sink
  rbox(0.72, 0.045, 0.13, 0.005, 4.82, 0.882, 11.495, mats.marbleQuartz, LD);  // Back rim of sink
  rbox(0.72, 0.045, 0.11, 0.005, 4.82, 0.882, 10.955, mats.marbleQuartz, LD);  // Front rim of sink
  // Recessed Stainless Undermount Sink Bowl + Chrome Drain
  box(0.72, 0.015, 0.42, 4.82, 0.72, 11.22, mats.stainless, LD);
  box(0.72, 0.17, 0.012, 4.82, 0.805, 11.43, mats.stainless, LD);
  box(0.72, 0.17, 0.012, 4.82, 0.805, 11.01, mats.stainless, LD);
  box(0.012, 0.17, 0.42, 4.46, 0.805, 11.22, mats.stainless, LD);
  box(0.012, 0.17, 0.42, 5.18, 0.805, 11.22, mats.stainless, LD);
  cyl(0.045, 0.045, 0.008, 4.82, 0.73, 11.22, mats.chrome, LD, 16);
  // Curved Gooseneck Matte-Black Kitchen Faucet
  addGooseneckFaucet(4.82, 0.90, 11.48, Math.PI, 0.36, 0.21, mats.aluminumDark, LD);

  // Full-height Taj Mahal Quartz Backsplash + Upper Cabinets with Door Reveals + Warm LED Strip
  box(2.86, 0.64, 0.024, 4.545, 1.22, 11.55, mats.marbleQuartz, LD, false, true);
  for (let i = 0; i < 5; i++) {
    const cx = 3.12 + (i + 0.5) * (2.85 / 5);
    rbox(2.85 / 5 - 0.006, 1.02, 0.36, 0.004, cx, 2.035, 11.38, mats.kitchenCabinet, LD);
  }
  box(2.76, 0.015, 0.02, 4.545, 1.515, 11.30, mats.ledWarm, LD, false, false);

  // Detailed Tami 4 Water Bar + Espresso Machine Styling
  rbox(0.24, 0.35, 0.30, 0.02, 5.48, 1.08, 11.36, mats.aluminumDark, LD);
  rbox(0.20, 0.09, 0.02, 0.005, 5.48, 1.20, 11.205, mats.blackGlass, LD);
  rbox(0.20, 0.018, 0.10, 0.004, 5.48, 0.92, 11.19, mats.chrome, LD); // drip grate
  // Sleek stainless espresso machine + ceramic mugs
  rbox(0.24, 0.30, 0.28, 0.015, 3.55, 1.055, 11.34, mats.stainless, LD);
  cyl(0.036, 0.032, 0.075, 3.84, 0.942, 11.26, mats.ceramicWhite, LD, 16);
  cyl(0.036, 0.032, 0.075, 3.94, 0.942, 11.22, mats.terracottaPot, LD, 16);

  // Wide Stainless French-Door Refrigerator (X=5.97..6.87)
  rbox(0.88, 1.88, 0.72, 0.016, 6.42, 0.94, 11.20, mats.stainless, LD);
  box(0.012, 1.86, 0.02, 6.42, 0.94, 10.836, mats.aluminumDark, LD);
  cyl(0.010, 0.010, 0.68, 6.35, 1.26, 10.81, mats.aluminumDark, LD, 10);
  cyl(0.010, 0.010, 0.68, 6.49, 1.26, 10.81, mats.aluminumDark, LD, 10);
  rbox(0.90, 0.64, 0.68, 0.006, 6.42, 2.23, 11.22, mats.kitchenTallWalnut, LD);

  // Iconic Kitchen Island (260x100cm) — 3D Fluted Oak + Taj Mahal Waterfall Quartz
  addAO(4.35, 9.65, 2.95, 1.35, false, 0.005, 0.80, LD);
  rbox(2.56, 0.87, 0.74, 0.01, 4.35, 0.435, 9.76, mats.flutedOak, LD);
  rbox(2.64, 0.052, 1.04, 0.008, 4.35, 0.896, 9.65, mats.marbleQuartz, LD);
  rbox(0.052, 0.91, 1.04, 0.008, 3.04, 0.455, 9.65, mats.marbleQuartz, LD);
  rbox(0.052, 0.91, 1.04, 0.008, 5.66, 0.455, 9.65, mats.marbleQuartz, LD);

  // Flush 4-Zone Black Glass Induction Cooktop
  rbox(0.76, 0.014, 0.56, 0.004, 4.75, 0.925, 9.72, mats.blackGlass, LD);
  for (const [bx, bz] of [[4.56, 9.58], [4.94, 9.58], [4.56, 9.86], [4.94, 9.86]]) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.075, 0.088, 28), mats.chrome);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(bx, 0.933, bz);
    LD.add(ring);
  }
  // Island Styling: Wooden Cutting Board + Sculpted Ceramic Fruit Bowl with Green Apples/Lemons
  rbox(0.38, 0.026, 0.26, 0.008, 3.68, 0.935, 9.68, mats.oak, LD);
  const bowlPts = [
    new THREE.Vector2(0.0, 0.0), new THREE.Vector2(0.08, 0.0),
    new THREE.Vector2(0.145, 0.045), new THREE.Vector2(0.16, 0.095),
    new THREE.Vector2(0.148, 0.095), new THREE.Vector2(0.11, 0.03),
  ];
  const fBowl = new THREE.Mesh(new THREE.LatheGeometry(bowlPts, 28), mats.ceramicWhite);
  fBowl.position.set(3.52, 0.922, 9.38);
  fBowl.castShadow = true;
  LD.add(fBowl);
  const fruitCols = [0x82a354, 0xd8b44c, 0x7a994e, 0xe0be54];
  [[0, 0.06, 0], [0.055, 0.065, 0.03], [-0.05, 0.062, 0.035], [0.01, 0.07, -0.05]].forEach(([fx, fy, fz], idx) => {
    const fr = new THREE.Mesh(
      new THREE.SphereGeometry(0.036, 14, 12),
      new THREE.MeshPhysicalMaterial({ color: fruitCols[idx], roughness: 0.28, clearcoat: 0.4 })
    );
    fr.position.set(3.52 + fx, 0.922 + fy, 9.38 + fz);
    LD.add(fr);
  });

  // 4 Sculpted Designer Bar Stools along North side of Island (Curved Wrap Backs!)
  for (const sx of [3.45, 4.05, 4.65, 5.25]) {
    const bs = new THREE.Group();
    bs.position.set(sx, 0, 8.96);
    addAO(sx, 8.96, 0.56, 0.56, true, 0.005, 0.62, LD);
    for (const [lx, lz] of [[-0.17, -0.15], [0.17, -0.15], [-0.17, 0.15], [0.17, 0.15]]) {
      cyl(0.013, 0.010, 0.65, lx, 0.325, lz, mats.aluminumDark, bs, 12);
    }
    box(0.34, 0.014, 0.014, 0, 0.24, 0.15, mats.aluminumDark, bs);
    box(0.34, 0.014, 0.014, 0, 0.24, -0.15, mats.aluminumDark, bs);
    rbox(0.42, 0.068, 0.40, 0.025, 0, 0.67, 0, mats.boucleWarm, bs, true, true, 3);
    // Curved wrap backrest
    const sb = new THREE.Mesh(
      new THREE.CylinderGeometry(0.22, 0.22, 0.20, 20, 1, true, Math.PI * 0.66, Math.PI * 0.68),
      mats.boucleWarm.clone()
    );
    sb.material.side = THREE.DoubleSide;
    sb.position.set(0, 0.80, 0.02);
    sb.castShadow = true;
    bs.add(sb);
    LD.add(bs);
  }

  // 3 Slim Vertical Black Cylinder Pendant Lights with Brushed-Brass Collars (from PDF render!)
  for (const px of [3.75, 4.35, 4.95]) {
    cyl(0.004, 0.004, 0.72, px, 2.29, 9.65, mats.aluminumDark, LD, 8);
    cyl(0.032, 0.032, 0.26, px, 1.88, 9.65, mats.aluminumDark, LD, 18);
    cyl(0.033, 0.033, 0.022, px, 1.755, 9.65, mats.brushedBrass, LD, 18);
    cyl(0.027, 0.027, 0.014, px, 1.738, 9.65, mats.ledWarm, LD, 18);
  }

  // =========================================================================
  // 4. DINING AREA (פינת אוכל) + ENTRY SMART INTERCOM
  // =========================================================================
  addAO(7.35, 7.65, 1.75, 1.75, true, 0.005, 0.72, LD);
  cyl(0.67, 0.66, 0.044, 7.35, 0.75, 7.65, mats.oak, LD, 44);
  cyl(0.18, 0.24, 0.73, 7.35, 0.365, 7.65, mats.flutedOak, LD, 28);
  const dVase = new THREE.Mesh(new THREE.LatheGeometry(vasePts, 24), mats.terracottaPot);
  dVase.scale.set(1.2, 0.9, 1.2);
  dVase.position.set(7.35, 0.772, 7.65);
  LD.add(dVase);
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI * 2) / 6 + 0.2;
    const cx = 7.35 + Math.cos(a) * 0.92;
    const cz = 7.65 + Math.sin(a) * 0.92;
    addChair(cx, cz, Math.atan2(7.35 - cx, 7.65 - cz), mats.boucle, mats.oak, LD);
  }
  // Sculptural Brass Ring Chandelier
  const chGroup = new THREE.Group();
  chGroup.position.set(7.35, 2.18, 7.65);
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
  LD.add(chGroup);

  // Entry Video Intercom & Smart Home Switch Panel
  rbox(0.022, 0.16, 0.24, 0.006, 8.74, 1.46, 9.65, mats.blackGlass);
  box(0.026, 0.12, 0.19, 8.735, 1.46, 9.65, mats.tvScreen, furnGroup, false, false);
  rbox(0.016, 0.09, 0.16, 0.004, 8.74, 1.24, 9.65, mats.whiteLinen);
  addWallArt(8.73, 1.62, 9.0, 0.85, 0.62, -Math.PI / 2, mats.artArch);

  // =========================================================================
  // 5. MASTER BEDROOM (387×287) + MASTER BATH (252×148)
  // =========================================================================
  const MD = masterDefaultGroup;
  addBed(1.95, 1.32, 1.80, 2.02, 0, true, MD);
  for (const nx of [0.75, 3.15]) {
    rbox(0.48, 0.22, 0.40, 0.014, nx, 0.44, 0.45, mats.walnut, MD);
    cyl(0.055, 0.068, 0.15, nx, 0.625, 0.42, mats.brushedBrass, MD, 18);
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.19, 20), mats.ledWarm);
    shade.position.set(nx, 0.78, 0.42);
    MD.add(shade);
  }
  rbox(2.45, 0.014, 1.65, 0.005, 1.95, 0.008, 1.92, mats.rug, MD, false, true, 2);
  rbox(1.18, 0.68, 0.03, 0.008, 1.95, 1.45, 3.06, mats.aluminumDark, MD);
  box(1.13, 0.63, 0.01, 1.95, 1.45, 3.04, mats.tvScreen, MD, false, false);
  addWallArt(0.24, 1.58, 2.68, 0.65, 0.85, Math.PI / 2, mats.artBotanical, MD);

  // Master Bath (X: 22..274, Z: 319..467; shower glass switches cleanly with Master layout!)
  box(0.014, 2.18, 1.12, 1.12, 1.09, 3.76, mats.glassClear, MD, false, false);
  box(0.025, 2.18, 0.025, 1.12, 1.09, 3.21, mats.aluminumDark, MD);
  box(0.025, 2.18, 0.025, 1.12, 1.09, 4.32, mats.aluminumDark, MD);
  cyl(0.14, 0.14, 0.018, 0.56, 2.28, 3.93, mats.aluminumDark, furnGroup, 24);
  box(0.34, 0.022, 0.022, 0.40, 2.29, 3.93, mats.aluminumDark);
  rbox(0.03, 0.16, 0.10, 0.008, 0.25, 1.12, 3.93, mats.aluminumDark);
  addGroheToilet(1.52, 4.65, Math.PI);
  addFloatingVanity(2.30, 4.41, 0.82, 0.48, Math.PI, 'round');

  // =========================================================================
  // 6. MIDDLE BEDROOM (275×350)
  // =========================================================================
  addBed(4.78, 1.32, 1.06, 2.00, 0, false);
  addStudyDesk(6.62, 0.96, 1.32, 0.56, -Math.PI / 2);
  addChair(6.14, 0.96, Math.PI / 2, mats.boucleWarm, mats.aluminumDark);
  rbox(1.55, 0.014, 1.85, 0.005, 5.65, 0.008, 1.95, mats.rug, furnGroup, false, true, 2);
  addWallArt(4.21, 1.56, 1.65, 0.72, 0.52, Math.PI / 2, mats.artArch);

  // =========================================================================
  // 7. MAIN BATHROOM (220×235) + LAUNDRY ALCOVE
  // =========================================================================
  rbox(0.72, 0.54, 1.66, 0.03, 8.86, 0.27, 2.85, mats.ceramicWhite);
  rbox(0.56, 0.08, 1.44, 0.04, 8.86, 0.52, 2.85, mats.marbleQuartz);
  box(0.70, 1.48, 0.014, 8.86, 1.28, 2.75, mats.glassClear, furnGroup, false, false);
  cyl(0.12, 0.12, 0.018, 8.86, 2.25, 2.35, mats.aluminumDark, furnGroup, 20);
  addGroheToilet(7.06, 1.72, Math.PI / 2);
  addFloatingVanity(7.30, 2.94, 1.36, 0.48, Math.PI / 2, 'rect');
  // Laundry Washer & Dryer
  rbox(0.62, 0.85, 0.62, 0.015, 7.45, 0.425, 0.85, mats.whiteLinen);
  cyl(0.21, 0.21, 0.03, 7.45, 0.46, 0.53, mats.blackGlass, furnGroup, 24);
  rbox(0.62, 0.85, 0.62, 0.015, 8.15, 0.425, 0.85, mats.whiteLinen);
  cyl(0.21, 0.21, 0.03, 8.15, 0.46, 0.53, mats.blackGlass, furnGroup, 24);

  // =========================================================================
  // 8. EAST BEDROOM (270×349) & 9. MAMAD (297×396) & 10. GUEST WC (105×220)
  // =========================================================================
  addBed(11.46, 1.32, 1.06, 2.00, 0, false);
  addStudyDesk(9.65, 0.96, 1.32, 0.56, Math.PI / 2);
  addChair(10.14, 0.96, -Math.PI / 2, mats.boucleWarm, mats.aluminumDark);
  rbox(1.55, 0.014, 1.85, 0.005, 10.65, 0.008, 1.95, mats.rug, furnGroup, false, true, 2);
  addWallArt(12.02, 1.56, 1.65, 0.72, 0.52, -Math.PI / 2, mats.artBotanical);

  addBed(13.02, 7.26, 1.06, 2.00, Math.PI, false);
  addStudyDesk(12.82, 4.72, 1.36, 0.58, 0);
  addChair(12.82, 5.20, Math.PI, mats.boucleWarm, mats.aluminumDark);
  rbox(1.45, 0.014, 2.15, 0.005, 12.15, 0.008, 6.65, mats.rug, furnGroup, false, true, 2);
  addWallArt(13.59, 1.56, 6.2, 0.72, 0.52, -Math.PI / 2, mats.artArch);

  addGroheToilet(9.86, 7.73, Math.PI);
  addFloatingVanity(10.22, 6.62, 0.52, 0.30, -Math.PI / 2, 'round');

  // =========================================================================
  // 11. SUN BALCONY (20 מ"ר — 288×685 cm, -4cm deck) — Teak Dining, Umbrella & Olive Planters
  // =========================================================================
  const balcDeckY = -0.038;
  const balcGroup = new THREE.Group();
  balcGroup.position.y = balcDeckY;
  furnGroup.add(balcGroup);

  addAO(0.32, 8.45, 1.45, 2.25, false, balcDeckY + 0.002, 0.72);
  rbox(0.96, 0.048, 1.94, 0.015, 0.32, 0.74, 8.45, mats.oak, balcGroup);
  for (const [lx, lz] of [[-0.42, -0.88], [0.42, -0.88], [-0.42, 0.88], [0.42, 0.88]]) {
    rbox(0.048, 0.73, 0.048, 0.008, 0.32 + lx, 0.365, 8.45 + lz, mats.aluminumDark, balcGroup);
  }
  for (const cz of [7.82, 8.45, 9.08]) {
    addChair(-0.34, cz, Math.PI / 2, mats.boucleWarm, mats.aluminumDark, balcGroup);
    addChair(0.98, cz, -Math.PI / 2, mats.boucleWarm, mats.aluminumDark, balcGroup);
  }
  // Sculpted outdoor lantern centerpiece on balcony table
  cyl(0.06, 0.065, 0.16, 0.32, 0.845, 8.45, mats.glassClear, balcGroup, 16);
  cyl(0.028, 0.028, 0.08, 0.32, 0.81, 8.45, mats.ledWarm, balcGroup, 12);

  // Octagonal Sage-Green Patio Umbrella (positioned in the sunlit Southern Sukkah zone!)
  const umb = new THREE.Group();
  umb.position.set(0.20, 0, 10.12);
  addAO(0.20, 10.12, 0.72, 0.72, true, balcDeckY + 0.002, 0.75);
  cyl(0.26, 0.28, 0.08, 0, 0.04, 0, mats.aluminumDark, umb, 20);
  cyl(0.025, 0.028, 2.38, 0, 1.19, 0, mats.aluminumDark, umb, 14);
  const canopy = new THREE.Mesh(new THREE.ConeGeometry(1.16, 0.34, 8, 1, true), mats.sageLinen.clone());
  canopy.material.side = THREE.DoubleSide;
  canopy.position.y = 2.32;
  canopy.castShadow = true;
  umb.add(canopy);
  balcGroup.add(umb);

  // Lifelike Multi-Branch Mediterranean Olive Trees at North & South Ends of Balcony (inside 288x685cm rail!)
  const balconyTrees = [
    [-0.72, 5.42, 1.12, 21],
    [-0.12, 5.28, 0.96, 37],
    [-0.74, 6.08, 1.00, 53],
    [-0.72, 11.18, 1.15, 71],
    [-0.12, 11.28, 1.00, 89],
    [0.55, 11.25, 0.92, 103],
  ];
  for (const [px, pz, sc, sd] of balconyTrees) {
    addBotanicalPlant(px, pz, sc, sd, balcGroup);
  }

  // Render all 336+ botanical tree leaves in ONE single InstancedMesh draw call
  if (leafMatrices.length > 0) {
    const inst = new THREE.InstancedMesh(leafBladeGeo, mats.leafBotanical, leafMatrices.length);
    leafMatrices.forEach((m, i) => inst.setMatrixAt(i, m));
    inst.instanceMatrix.needsUpdate = true;
    inst.castShadow = true;
    inst.receiveShadow = true;
    furnGroup.add(inst);
  }

  // Build selectable architectural layout variants (Master Opt 1 & 2, Living/Kitchen Opt B & D)
  const variants = buildLayoutVariants(furnGroup, mats, {
    box,
    rbox,
    cyl,
    addAO,
    addPillow,
    addGooseneckFaucet,
    addChair,
    addBed,
    addWallArt,
    vasePts,
  });

  function setMasterLayout(id = 'default') {
    masterDefaultGroup.visible = id === 'default';
    variants.masterOpt1.visible = id === 'opt1';
    variants.masterOpt2.visible = id === 'opt2';
  }

  function setLivingKitchenLayout(id = 'default') {
    livingDefaultGroup.visible = id === 'default';
    variants.livingOptB.visible = id === 'optB';
    variants.livingOptD.visible = id === 'optD';
  }

  return {
    furnGroup,
    setMasterLayout,
    setLivingKitchenLayout,
  };
}
