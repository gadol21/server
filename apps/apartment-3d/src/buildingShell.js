import * as THREE from 'three';

/**
 * Official 7-Story Building Shell & Context from Arkhod Architects DWFx Permit
 * (Sheet 4B2 — David Elazar 5–7, Ra'anana):
 *
 * Coordinate reference: Apartment 17 (Floor 4, +13.80m) floor = y: 0.00
 *   - Ground (+0.00m): y = -13.80 (height 3.60m)
 *   - Floor 1 (+3.60m): y = -10.20 (height 3.40m)
 *   - Floor 2 (+7.00m): y = -6.80  (height 3.40m)
 *   - Floor 3 (+10.40m): y = -3.40 (height 3.40m)
 *   - Floor 4 (+13.80m): y =  0.00 (Apartment 17 NW + Neighbor Apt 20 SW + Core/East Apts)
 *   - Floor 5 (+17.20m): y = +3.40 (Apt 21 staggered 12m² balcony above our North 4.08m)
 *   - Floor 6 (+20.60m): y = +6.80 (Alternating 20m² balcony above Floor 5)
 *   - Floor 7 (+24.00m): y = +10.20 (Setback Penthouse with oak-toned terrace rail)
 *   - Roof Parapet (+27.60..+28.70m): y = +13.80..+14.90
 *
 * Hidden automatically in Dollhouse 3D mode so top-down floor plan stays unobstructed;
 * visible in First-Person Walk mode and Exterior Building 3D mode.
 */
export function buildBuildingShell(scene, mats) {
  const buildingGroup = new THREE.Group();
  buildingGroup.name = 'building_shell_david_elazar_5_7';
  scene.add(buildingGroup);

  const stoneMat = mats.stoneFacade;
  const alumLight = mats.anodizedAlumLight;
  const fasciaDark = mats.alumFasciaDark;
  const klilDark = mats.klilOnyx;
  const glassDark = new THREE.MeshPhysicalMaterial({
    color: 0x223244,
    roughness: 0.08,
    metalness: 0.25,
    clearcoat: 0.9,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.2,
  });
  const lobbyGlass = new THREE.MeshPhysicalMaterial({
    color: 0x3b4e5c,
    roughness: 0.1,
    metalness: 0.2,
    clearcoat: 0.85,
  });
  const interiorGlow = new THREE.MeshStandardMaterial({
    color: 0xebe3d3,
    emissive: 0xffd29a,
    emissiveIntensity: 0.08,
    roughness: 0.85,
  });
  const basePlinthMat = new THREE.MeshStandardMaterial({
    color: 0xd5cec2,
    roughness: 0.88,
  });

  function addMesh(w, h, d, x, y, z, mat, cast = false, recv = true) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = cast;
    m.receiveShadow = recv;
    buildingGroup.add(m);
    return m;
  }

  // Collect all exterior balcony vertical pickets into ONE InstancedMesh (1 GPU draw call!)
  const picketMatrices = [];
  const pDummy = new THREE.Object3D();
  function queuePicketsWest(x, yBottom, yTop, zStart, zEnd) {
    const h = yTop - yBottom;
    const my = (yTop + yBottom) / 2;
    for (let z = zStart + 0.14; z < zEnd - 0.10; z += 0.14) {
      pDummy.position.set(x, my, z);
      pDummy.scale.set(1, h, 1);
      pDummy.updateMatrix();
      picketMatrices.push(pDummy.matrix.clone());
    }
  }
  function queuePicketsEW(xStart, xEnd, yBottom, yTop, z) {
    const h = yTop - yBottom;
    const my = (yTop + yBottom) / 2;
    for (let x = xStart + 0.14; x < xEnd - 0.10; x += 0.14) {
      pDummy.position.set(x, my, z);
      pDummy.scale.set(1, h, 1);
      pDummy.updateMatrix();
      picketMatrices.push(pDummy.matrix.clone());
    }
  }

  // Helper: add a framed Klil Onyx Black 66 exterior window on West (-X) or North (-Z) or South (+Z) face
  function addExtWindowWest(x, y, z, winH, winW) {
    addMesh(0.08, winH + 0.08, winW + 0.08, x - 0.02, y, z, klilDark);
    addMesh(0.04, winH - 0.04, winW - 0.04, x - 0.04, y, z, glassDark);
    if (winW > 1.2) {
      addMesh(0.06, winH, 0.045, x - 0.05, y, z, klilDark);
    }
  }
  function addExtWindowNorth(x, y, z, winW, winH) {
    addMesh(winW + 0.08, winH + 0.08, 0.08, x, y, z - 0.02, klilDark);
    addMesh(winW - 0.04, winH - 0.04, 0.04, x, y, z - 0.04, glassDark);
    if (winW > 1.1) {
      addMesh(0.045, winH, 0.06, x, y, z - 0.05, klilDark);
    }
  }
  function addExtWindowSouth(x, y, z, winW, winH) {
    addMesh(winW + 0.08, winH + 0.08, 0.08, x, y, z + 0.02, klilDark);
    addMesh(winW - 0.04, winH - 0.04, 0.04, x, y, z + 0.04, glassDark);
    if (winW > 1.1) {
      addMesh(0.045, winH, 0.06, x, y, z + 0.05, klilDark);
    }
  }

  // Helper: build a cantilevered balcony slab + RAL 9017 dark fascia + oak soffit + picket railing
  function addBalconyModule(yFloor, zStart, zEnd, includeSlab = true, castShadow = false) {
    const bx1 = -1.18, bx2 = 1.70;
    const bw = bx2 - bx1;
    const cx = (bx1 + bx2) / 2;
    const bl = zEnd - zStart;
    const cz = (zStart + zEnd) / 2;

    if (includeSlab) {
      // Dark charcoal RAL 9017 fascia slab (34 cm thick matching permit elevation bands)
      addMesh(bw + 0.04, 0.34, bl + 0.04, cx, yFloor - 0.17, cz, fasciaDark, castShadow, true);
      // Warm oak soffit underside
      const sof = new THREE.Mesh(new THREE.PlaneGeometry(bw - 0.08, bl - 0.08), mats.balconyOakSoffit);
      sof.rotation.x = Math.PI / 2;
      sof.position.set(cx, yFloor - 0.345, cz);
      buildingGroup.add(sof);
    }
    // Top & bottom RAL 9017 rails (H = 1.05m per permit!)
    const railTop = yFloor + 1.01;
    const railBot = yFloor + 0.10;
    addMesh(0.05, 0.04, bl, bx1 + 0.05, railTop, cz, fasciaDark);
    addMesh(0.04, 0.03, bl, bx1 + 0.05, railBot, cz, fasciaDark);
    addMesh(bw, 0.04, 0.05, cx, railTop, zStart + 0.04, fasciaDark);
    addMesh(bw, 0.04, 0.05, cx, railTop, zEnd - 0.04, fasciaDark);
    // Corner posts
    addMesh(0.05, 1.04, 0.05, bx1 + 0.05, yFloor + 0.50, zStart + 0.05, fasciaDark);
    addMesh(0.05, 1.04, 0.05, bx1 + 0.05, yFloor + 0.50, zEnd - 0.05, fasciaDark);
    queuePicketsWest(bx1 + 0.05, railBot, railTop, zStart, zEnd);
    queuePicketsEW(bx1, bx2, railBot, railTop, zStart + 0.04);
    queuePicketsEW(bx1, bx2, railBot, railTop, zEnd - 0.04);
  }

  // =========================================================================
  // 1. BUILDING 5 (דוד אלעזר 5) — FLOORS 0..6 + PENTHOUSE FLOOR 7
  // Footprint in world meters (relative to Apt 17 NW corner at x=0, z=0):
  //   - North Bedroom Pier: x = 0..12.26, z = 0..4.89
  //   - Recessed West Living/Kitchen Bay (Apt 17 North + Apt 20 South): x = 1.70..13.86, z = 4.89..18.61
  //   - South Bedroom Pier (Apt 20 mirrored south end): x = 0..12.26, z = 18.61..23.50
  //   - East Core & East Apartments (Apt 18 & 19): x = 13.86..24.20, z = 4.20..23.50
  // =========================================================================
  const floorSpecs = [
    { num: 0, y: -13.80, h: 3.60, northBig: false, southBig: false, isGround: true },
    { num: 1, y: -10.20, h: 3.40, northBig: false, southBig: true  },
    { num: 2, y: -6.80,  h: 3.40, northBig: true,  southBig: false },
    { num: 3, y: -3.40,  h: 3.40, northBig: false, southBig: true  },
    { num: 4, y:  0.00,  h: 3.40, northBig: true,  southBig: false, isApt17Floor: true },
    { num: 5, y:  3.40,  h: 3.40, northBig: false, southBig: true  },
    { num: 6, y:  6.80,  h: 3.40, northBig: true,  southBig: false },
  ];

  for (const fl of floorSpecs) {
    const midY = fl.y + fl.h / 2;

    if (fl.isGround) {
      // Ground floor limestone base plinth + lobby & garden apartments
      addMesh(12.26, fl.h, 23.50, 6.13, midY, 11.75, basePlinthMat);
      addMesh(11.94, fl.h, 19.30, 18.23, midY, 13.85, basePlinthMat);
      // Ground-floor wide garden sliders along West elevation
      for (const gz of [2.4, 7.0, 10.6, 13.8, 17.2, 21.0]) {
        addExtWindowWest(0.0, fl.y + 1.45, gz, 2.35, 2.6);
      }
      // North ground windows
      for (const gx of [1.9, 5.6, 10.7]) {
        addExtWindowNorth(gx, fl.y + 1.45, 0.0, 1.8, 2.2);
      }
      continue;
    }

    if (fl.isApt17Floor) {
      // FLOOR 4 (+13.80m): Leave Apt 17's entire NW footprint (x: -1.2..13.86, z: 0..11.79) OPEN!
      // Add seamless 40cm exterior slab-edge spandrel (y: 3.00..3.40) bridging Apt 17's 3.00m ceiling to Floor 5 (+3.40m)
      addMesh(12.28, 0.40, 0.24, 6.13, 3.20, 0.11, stoneMat);      // North spandrel
      addMesh(0.24, 0.40, 4.91, 0.11, 3.20, 2.445, stoneMat);      // West Master pier spandrel
      addMesh(1.94, 0.40, 0.24, 0.96, 3.20, 4.78, stoneMat);       // Master Bath South return spandrel
      addMesh(0.24, 0.40, 6.92, 1.81, 3.20, 8.34, alumLight);      // West recessed balcony spandrel (RAL 9018)
      addMesh(0.24, 0.40, 4.14, 12.15, 3.20, 2.07, stoneMat);      // East Bedroom spandrel
      addMesh(0.26, 0.40, 4.46, 13.74, 3.20, 6.37, stoneMat);      // Mamad East spandrel
      // Build Neighbor Apt 20 (South) + East Core/Apartments (x: 13.86..24.20)
      // Neighbor Apt 20 recessed west wall (z: 11.79..18.61)
      addMesh(12.16, fl.h, 6.82, 7.78, midY, 15.20, alumLight);
      // Neighbor Apt 20 south stone pier (z: 18.61..23.50)
      addMesh(12.26, fl.h, 4.89, 6.13, midY, 21.055, stoneMat);
      // East Wing & Elevator/Stair Core (x: 13.86..24.20, z: 4.30..23.50) — cleanly east of Apt 17 Mamad!
      addMesh(10.34, fl.h, 19.20, 19.03, midY, 13.90, stoneMat);
      // Neighbor Apt 20 west windows & 12m² staggered south balcony (z: 14.53..18.61, 2.79m south of ours!)
      addExtWindowWest(1.70, fl.y + 1.55, 13.15, 1.35, 1.05);
      addExtWindowWest(1.70, fl.y + 1.25, 16.65, 2.45, 3.20);
      addExtWindowWest(0.00, fl.y + 1.55, 21.85, 1.35, 1.40);
      addExtWindowWest(0.00, fl.y + 1.75, 19.70, 0.85, 0.80);
      addBalconyModule(fl.y, 14.53, 18.61, true, false);
      // South facade windows of Apt 20
      for (const sx of [1.9, 5.6, 10.7]) {
        addExtWindowSouth(sx, fl.y + 1.55, 23.50, 1.35, 1.35);
      }
      continue;
    }

    // Standard residential floors (Floors 1, 2, 3 below Apt 17; Floors 5, 6 above Apt 17)
    // 1) North stone pier (x: 0..12.26, z: 0..4.89)
    addMesh(12.26, fl.h, 4.89, 6.13, midY, 2.445, stoneMat);
    // 2) Recessed center balcony bay (x: 1.70..13.86, z: 4.89..18.61) — RAL 9018 anodized aluminum!
    addMesh(12.16, fl.h, 13.72, 7.78, midY, 11.75, alumLight);
    // 3) South stone pier (x: 0..12.26, z: 18.61..23.50)
    addMesh(12.26, fl.h, 4.89, 6.13, midY, 21.055, stoneMat);
    // 4) East core & East Apartments (x: 13.86..24.20, z: 4.30..23.50)
    addMesh(10.34, fl.h, 19.20, 19.03, midY, 13.90, stoneMat);

    // North facade windows + Alukal RAL 9017 vertical laundry louver column (exact match to elev_north-1.png!)
    addExtWindowNorth(1.90, fl.y + 1.55, 0.0, 1.50, 1.30);
    addExtWindowNorth(5.60, fl.y + 1.55, 0.0, 1.30, 1.30);
    addExtWindowNorth(10.69, fl.y + 1.55, 0.0, 1.30, 1.30);
    // Vertical Alukal dark louver column at Laundry Alcove (x: 7.14..9.14)
    addMesh(2.00, fl.h - 0.35, 0.14, 8.14, midY - 0.1, -0.02, fasciaDark);
    for (let s = 0; s < 6; s++) {
      addMesh(1.94, 0.03, 0.18, 8.14, fl.y + 0.4 + s * 0.48, -0.05, klilDark);
    }

    // South facade windows
    addExtWindowSouth(1.90, fl.y + 1.55, 23.50, 1.50, 1.30);
    addExtWindowSouth(5.60, fl.y + 1.55, 23.50, 1.30, 1.30);
    addExtWindowSouth(10.69, fl.y + 1.55, 23.50, 1.30, 1.30);
    addMesh(2.00, fl.h - 0.35, 0.14, 8.14, midY - 0.1, 23.52, fasciaDark);

    // West stone pier windows (Master bedroom & Master bath on North & South piers)
    addExtWindowWest(0.0, fl.y + 1.55, 1.65, 1.30, 1.40);
    addExtWindowWest(0.0, fl.y + 1.75, 3.85, 0.85, 0.80);
    addExtWindowWest(0.0, fl.y + 1.55, 21.85, 1.30, 1.40);
    addExtWindowWest(0.0, fl.y + 1.75, 19.70, 0.85, 0.80);

    // West recessed bay vitrines & kitchen windows (matching Apt 17 + Apt 20 rhythm!)
    addExtWindowWest(1.70, fl.y + 1.25, 6.75, 2.45, 3.20);
    addExtWindowWest(1.70, fl.y + 1.55, 10.45, 1.25, 1.00);
    addExtWindowWest(1.70, fl.y + 1.55, 13.15, 1.25, 1.00);
    addExtWindowWest(1.70, fl.y + 1.25, 16.75, 2.45, 3.20);

    // Alternating Staggered Balconies (20m² = 6.85m vs 12m² = 4.08m, creating real Sukkah voids!)
    if (fl.northBig) {
      // North Apt: 20m² balcony (z: 4.89..11.74), South Apt: 12m² balcony (z: 14.53..18.61)
      addBalconyModule(fl.y, 4.89, 11.74, true, fl.num === 6);
      addBalconyModule(fl.y, 14.53, 18.61, true, false);
    } else {
      // North Apt: 12m² balcony (z: 4.89..8.97), South Apt: 20m² balcony (z: 11.74..18.61)
      // Note: On Floor 5 (num === 5), the north slab itself is built inside ceilingGroup for walk/dollhouse sync!
      addBalconyModule(fl.y, 4.89, 8.97, fl.num !== 5, false);
      addBalconyModule(fl.y, 11.74, 18.61, true, false);
    }
  }

  // =========================================================================
  // 2. FLOOR 7 PENTHOUSE SETBACK (+24.00m -> y = +10.20..+14.90)
  // Matches elev_west-1.png & elev_north-1.png: warm oak-toned perimeter terrace railing + setback roof volume!
  // =========================================================================
  const roofBaseY = 10.20;
  // Main Building 5 roof slab coping
  addMesh(12.40, 0.34, 23.66, 6.13, roofBaseY - 0.17, 11.75, fasciaDark);
  addMesh(10.50, 0.34, 19.36, 19.03, roofBaseY - 0.17, 13.90, fasciaDark);

  // Iconic warm oak-toned penthouse terrace balustrade wrapping the 7th floor perimeter!
  const phRailH = 1.15;
  const phRailY = roofBaseY + phRailH / 2;
  addMesh(0.10, phRailH, 23.60, -0.02, phRailY, 11.75, mats.penthouseOakRail);
  addMesh(12.30, phRailH, 0.10, 6.13, phRailY, -0.02, mats.penthouseOakRail);
  addMesh(12.30, phRailH, 0.10, 6.13, phRailY, 23.52, mats.penthouseOakRail);
  addMesh(10.40, phRailH, 0.10, 19.03, phRailY, 23.52, mats.penthouseOakRail);
  addMesh(0.10, phRailH, 19.30, 24.22, phRailY, 13.90, mats.penthouseOakRail);

  // Setback Penthouse residential volume (set back ~2.4m from west/north/south edges)
  addMesh(17.8, 3.40, 18.2, 12.6, roofBaseY + 1.70, 11.8, alumLight);
  // Dark roof technical parapet crown (+27.60..+28.70)
  addMesh(18.1, 0.95, 18.5, 12.6, roofBaseY + 3.85, 11.8, fasciaDark);
  // Penthouse west terrace glass sliders
  for (const pz of [5.8, 9.6, 14.0, 17.8]) {
    addExtWindowWest(3.70, roofBaseY + 1.35, pz, 2.55, 2.8);
  }
  for (const px of [6.5, 10.8, 15.2]) {
    addExtWindowNorth(px, roofBaseY + 1.35, 2.70, 2.6, 2.55);
  }

  // =========================================================================
  // 3. TWIN BUILDING WING — DAVID ELAZAR 7 (Stepped North-East per floor4-1.png)
  // Positioned cleanly NE (x: 16.2..34.8, z: -23.5..-1.2) so it NEVER blocks Apt 17 North/East views!
  // =========================================================================
  const b7x = 25.5, b7z = -12.4, b7w = 18.6, b7d = 22.2;
  addMesh(b7w, 24.0, b7d, b7x, -1.80, b7z, stoneMat);
  // Penthouse setback on Building 7
  addMesh(b7w + 0.1, 1.15, b7d + 0.1, b7x, roofBaseY + 0.57, b7z, mats.penthouseOakRail);
  addMesh(b7w - 4.0, 3.40, b7d - 4.0, b7x, roofBaseY + 1.70, b7z, alumLight);
  addMesh(b7w - 3.7, 0.95, b7d - 3.7, b7x, roofBaseY + 3.85, b7z, fasciaDark);
  // Recessed west-facing balcony bands on Building 7 (visible from our North windows & Building Orbit view!)
  for (let fy = -10.20; fy <= 6.80; fy += 3.40) {
    addMesh(0.25, 0.34, 12.6, 16.10, fy - 0.17, b7z, fasciaDark);
    addExtWindowWest(16.20, fy + 1.35, b7z - 3.2, 2.3, 3.0);
    addExtWindowWest(16.20, fy + 1.35, b7z + 3.2, 2.3, 3.0);
    // South face windows facing the courtyard between Building 5 & Building 7
    addExtWindowSouth(19.5, fy + 1.55, -1.30, 1.4, 1.3);
    addExtWindowSouth(24.5, fy + 1.55, -1.30, 1.4, 1.3);
  }

  // Subtle warm recessed interior backing glow inside Floor 4 Apt 17 exterior view marker (none inside rooms!)
  // Instanced vertical steel pickets across ALL floors of Building 5 in 1 single GPU draw call!
  if (picketMatrices.length > 0) {
    const pGeo = new THREE.BoxGeometry(0.016, 1.0, 0.016);
    const inst = new THREE.InstancedMesh(pGeo, fasciaDark, picketMatrices.length);
    picketMatrices.forEach((m, i) => inst.setMatrixAt(i, m));
    inst.instanceMatrix.needsUpdate = true;
    buildingGroup.add(inst);
  }

  // Subtle architectural stone garden boundary wall along West & North lot line (גדר אבן טבעית גוון בהיר)
  const groundY = -13.80;
  addMesh(0.28, 1.55, 58.0, -7.2, groundY + 0.775, 4.0, stoneMat);
  addMesh(42.0, 1.55, 0.28, 13.8, groundY + 0.775, -25.0, stoneMat);

  // Silence unused variable lint if any
  void lobbyGlass;
  void interiorGlow;

  return { buildingGroup };
}
