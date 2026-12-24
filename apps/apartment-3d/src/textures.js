import * as THREE from 'three';

function makeCanvas(w, h, drawFn) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  drawFn(ctx, w, h);
  return c;
}

function toTexture(canvas, repeatX = 1, repeatY = 1, isColor = true) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 8;
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// Deterministic pseudo-random helper for crisp reproducible textures
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createMaterials() {
  // 1. Large-Format 100x100cm Porcelain Granite Floor (Warm Sand Travertine)
  const porcelainColor = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(101);
    ctx.fillStyle = '#d5cab9';
    ctx.fillRect(0, 0, w, h);

    // Soft organic stone clouding
    for (let i = 0; i < 65; i++) {
      const x = rand() * w, y = rand() * h;
      const r = 40 + rand() * 110;
      const g = ctx.createRadialGradient(x, y, 2, x, y, r);
      const tone = rand() > 0.5 ? 'rgba(192,179,162,0.28)' : 'rgba(232,223,209,0.26)';
      g.addColorStop(0, tone);
      g.addColorStop(1, 'rgba(213,202,185,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    // Delicate natural stone veins
    ctx.strokeStyle = 'rgba(154,140,122,0.28)';
    for (let v = 0; v < 16; v++) {
      ctx.lineWidth = 0.9 + rand() * 2.0;
      ctx.beginPath();
      let x = rand() * w, y = rand() * h;
      ctx.moveTo(x, y);
      for (let s = 0; s < 5; s++) {
        x += (rand() - 0.35) * 90;
        y += (rand() - 0.5) * 50;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    // Subtle speckle grain
    for (let i = 0; i < 2400; i++) {
      ctx.fillStyle = rand() > 0.5 ? 'rgba(142,130,114,0.16)' : 'rgba(246,240,232,0.16)';
      ctx.fillRect(rand() * w, rand() * h, 1.5, 1.5);
    }
    // Crisp 2mm rectified porcelain grout line around 1x1m tile edge
    ctx.strokeStyle = '#a69a88';
    ctx.lineWidth = 3.5;
    ctx.strokeRect(1.75, 1.75, w - 3.5, h - 3.5);
  });

  const porcelainRough = makeCanvas(512, 512, (ctx, w, h) => {
    ctx.fillStyle = '#484848'; // satin ~0.28 roughness
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#d8d8d8'; // matte grout
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, w - 4, h - 4);
  });

  // 2. Wet Rooms Anti-Slip Porcelain 60x60 (Cool Warm-Grey Stone)
  const wetFloorColor = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(202);
    ctx.fillStyle = '#b7b2a9';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 45; i++) {
      const x = rand() * w, y = rand() * h, r = 30 + rand() * 80;
      const g = ctx.createRadialGradient(x, y, 2, x, y, r);
      g.addColorStop(0, rand() > 0.5 ? 'rgba(150,145,137,0.28)' : 'rgba(205,201,194,0.24)');
      g.addColorStop(1, 'rgba(183,178,169,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    for (let i = 0; i < 2800; i++) {
      ctx.fillStyle = 'rgba(110,106,100,0.16)';
      ctx.fillRect(rand() * w, rand() * h, 1.4, 1.4);
    }
    ctx.strokeStyle = '#8b867e';
    ctx.lineWidth = 3.5;
    ctx.strokeRect(1.75, 1.75, w - 3.5, h - 3.5);
  });

  // 3. Bathroom Wall Tile (Large Warm Limestone 60x120)
  const bathWallColor = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(209);
    ctx.fillStyle = '#d8d2c7';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 40; i++) {
      const x = rand() * w, y = rand() * h, r = 40 + rand() * 90;
      const g = ctx.createRadialGradient(x, y, 2, x, y, r);
      g.addColorStop(0, 'rgba(188,180,168,0.24)');
      g.addColorStop(1, 'rgba(216,210,199,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.strokeStyle = '#b4ac9f';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2);
    ctx.moveTo(0, 0); ctx.lineTo(w, 0);
    ctx.moveTo(0, 0); ctx.lineTo(0, h);
    ctx.stroke();
  });

  // 4. Balcony Wood-Look Deck Porcelain (Rich Warm Teak Planks)
  const deckColor = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(303);
    const planks = 6;
    const pw = w / planks;
    for (let p = 0; p < planks; p++) {
      const baseHue = 28 + (rand() - 0.5) * 4;
      const baseLit = 40 + (rand() - 0.5) * 6;
      ctx.fillStyle = `hsl(${baseHue}, 38%, ${baseLit}%)`;
      ctx.fillRect(p * pw, 0, pw, h);
      // Wood grain streaks
      for (let g = 0; g < 42; g++) {
        const gx = p * pw + rand() * pw;
        ctx.strokeStyle = rand() > 0.45 ? 'rgba(54,30,12,0.24)' : 'rgba(204,166,118,0.18)';
        ctx.lineWidth = 0.9 + rand() * 2.2;
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.bezierCurveTo(gx + (rand() - 0.5) * 6, h * 0.33, gx + (rand() - 0.5) * 6, h * 0.66, gx, h);
        ctx.stroke();
      }
      // Plank seam
      ctx.fillStyle = '#332215';
      ctx.fillRect(p * pw, 0, 3.5, h);
      // Cross joint staggered
      const jy = ((p * 173 + 90) % (h - 40)) + 20;
      ctx.fillRect(p * pw, jy, pw, 2.5);
    }
  });

  // 5. Infinity / Caesarstone Veined Marble Quartz
  const marbleColor = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(404);
    ctx.fillStyle = '#f5f2ec';
    ctx.fillRect(0, 0, w, h);
    // Warm clouding
    for (let i = 0; i < 30; i++) {
      const x = rand() * w, y = rand() * h, r = 50 + rand() * 120;
      const g = ctx.createRadialGradient(x, y, 2, x, y, r);
      g.addColorStop(0, 'rgba(222,213,198,0.22)');
      g.addColorStop(1, 'rgba(245,242,236,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    // Diagonal marble veins (Taj Mahal / Calacatta Gold look)
    for (let v = 0; v < 18; v++) {
      ctx.strokeStyle = v % 3 === 0 ? 'rgba(170,152,126,0.34)' : 'rgba(155,152,148,0.24)';
      ctx.lineWidth = v % 4 === 0 ? 2.6 : 1.0;
      ctx.beginPath();
      let x = -30 + rand() * (w * 0.6), y = rand() * h;
      ctx.moveTo(x, y);
      for (let s = 0; s < 8; s++) {
        x += 40 + rand() * 45;
        y += (rand() - 0.42) * 48;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  });

  // 6. Natural Warm Oak & Dark Walnut Wood Grain
  function makeWoodCanvas(seed, baseHex, darkStroke, lightStroke, fluted = false) {
    return makeCanvas(512, 512, (ctx, w, h) => {
      const rand = mulberry32(seed);
      ctx.fillStyle = baseHex;
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 160; i++) {
        const x = rand() * w;
        ctx.strokeStyle = rand() > 0.4 ? darkStroke : lightStroke;
        ctx.lineWidth = 0.7 + rand() * 2.2;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.bezierCurveTo(x + (rand() - 0.5) * 14, h * 0.3, x + (rand() - 0.5) * 14, h * 0.7, x, h);
        ctx.stroke();
      }
      if (fluted) {
        const slats = 24;
        const sw = w / slats;
        for (let s = 0; s < slats; s++) {
          const sx = s * sw;
          const grad = ctx.createLinearGradient(sx, 0, sx + sw, 0);
          grad.addColorStop(0, 'rgba(20,12,6,0.48)');
          grad.addColorStop(0.18, 'rgba(255,245,230,0.08)');
          grad.addColorStop(0.75, 'rgba(0,0,0,0.05)');
          grad.addColorStop(1, 'rgba(20,12,6,0.45)');
          ctx.fillStyle = grad;
          ctx.fillRect(sx, 0, sw, h);
        }
      }
    });
  }

  const oakTex = toTexture(makeWoodCanvas(501, '#b9936a', 'rgba(90,58,28,0.18)', 'rgba(232,205,170,0.18)'), 1, 1);
  const flutedOakTex = toTexture(makeWoodCanvas(502, '#a77e56', 'rgba(72,44,20,0.2)', 'rgba(225,194,155,0.16)', true), 2, 1);
  const walnutTex = toTexture(makeWoodCanvas(503, '#584031', 'rgba(30,18,12,0.26)', 'rgba(138,105,82,0.18)'), 1, 1);

  // 7. Bouclé / Linen Fabric & Sage Woven Rug
  const boucleTex = toTexture(makeCanvas(256, 256, (ctx, w, h) => {
    const rand = mulberry32(601);
    ctx.fillStyle = '#ede7dd';
    ctx.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 3) {
      for (let x = 0; x < w; x += 3) {
        const d = (rand() - 0.5) * 20;
        ctx.fillStyle = `rgb(${233 + d},${226 + d},${215 + d})`;
        ctx.fillRect(x, y, 2.5, 2.5);
      }
    }
  }), 5, 5);

  const rugTex = toTexture(makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(602);
    ctx.fillStyle = '#c8d2ca'; // subtle architectural sage-stone matching floor plan & PDF
    ctx.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 4) {
      ctx.fillStyle = y % 8 === 0 ? 'rgba(155,168,158,0.26)' : 'rgba(232,236,230,0.26)';
      ctx.fillRect(0, y, w, 2);
    }
    for (let x = 0; x < w; x += 4) {
      ctx.fillStyle = 'rgba(145,156,148,0.14)';
      ctx.fillRect(x, 0, 1.5, h);
    }
    // Subtle geometric border line
    ctx.strokeStyle = 'rgba(118,132,122,0.38)';
    ctx.lineWidth = 10;
    ctx.strokeRect(26, 26, w - 52, h - 52);
    for (let i = 0; i < 4000; i++) {
      ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.14)' : 'rgba(90,104,96,0.12)';
      ctx.fillRect(rand() * w, rand() * h, 2, 2);
    }
  }), 1, 1);

  const sageLinenTex = toTexture(makeCanvas(256, 256, (ctx, w, h) => {
    const rand = mulberry32(603);
    ctx.fillStyle = '#b9cabd';
    ctx.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 2) {
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fillRect(0, y, w, 1);
    }
    for (let i = 0; i < 1800; i++) {
      ctx.fillStyle = rand() > 0.5 ? 'rgba(95,118,102,0.1)' : 'rgba(240,248,242,0.1)';
      ctx.fillRect(rand() * w, rand() * h, 1.5, 1.5);
    }
  }), 3, 3);

  // 8. Eggshell Architectural Wall Plaster
  const plasterTex = toTexture(makeCanvas(256, 256, (ctx, w, h) => {
    const rand = mulberry32(701);
    ctx.fillStyle = '#f4f1ea';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 3000; i++) {
      const v = 236 + Math.floor((rand() - 0.5) * 10);
      ctx.fillStyle = `rgb(${v},${v - 2},${v - 7})`;
      ctx.fillRect(rand() * w, rand() * h, 2, 2);
    }
  }), 4, 4);

  // 9. Minimalist Architectural Wall Art & TV Ambient Display
  function makeArtCanvas(style) {
    return makeCanvas(512, 340, (ctx, w, h) => {
      if (style === 'tv') {
        const g = ctx.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, '#18242e');
        g.addColorStop(0.5, '#2b4048');
        g.addColorStop(1, '#c89b6e');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
        // Subtle architectural hills sunset artwork
        ctx.fillStyle = 'rgba(245,214,175,0.85)';
        ctx.beginPath(); ctx.arc(w * 0.72, h * 0.34, 42, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#1f2e34';
        ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(0, h * 0.65); ctx.quadraticCurveTo(w * 0.35, h * 0.45, w * 0.65, h * 0.72); ctx.lineTo(w, h * 0.56); ctx.lineTo(w, h); ctx.fill();
        ctx.fillStyle = '#131d22';
        ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(0, h * 0.78); ctx.quadraticCurveTo(w * 0.5, h * 0.68, w, h * 0.82); ctx.lineTo(w, h); ctx.fill();
      } else if (style === 'arch') {
        ctx.fillStyle = '#f3ede2';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#c58f6a';
        ctx.beginPath(); ctx.arc(w * 0.5, h * 0.55, 105, Math.PI, 0); ctx.lineTo(w * 0.5 + 105, h * 0.88); ctx.lineTo(w * 0.5 - 105, h * 0.88); ctx.fill();
        ctx.fillStyle = '#33463c';
        ctx.beginPath(); ctx.arc(w * 0.34, h * 0.36, 48, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#1e2421'; ctx.lineWidth = 3;
        ctx.strokeRect(24, 24, w - 48, h - 48);
      } else {
        ctx.fillStyle = '#efeae0';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#7b9484';
        ctx.fillRect(60, 45, 165, 250);
        ctx.fillStyle = '#d7c3a8';
        ctx.beginPath(); ctx.arc(340, 170, 92, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#3d453f'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(140, 290); ctx.quadraticCurveTo(250, 120, 420, 75); ctx.stroke();
      }
    });
  }

  return {
    // Architectural
    wallInterior: new THREE.MeshStandardMaterial({
      map: plasterTex,
      color: 0xece6dc,
      roughness: 0.88,
      metalness: 0.0,
    }),
    wallAccent: new THREE.MeshStandardMaterial({
      map: plasterTex,
      color: 0xd9d0c2,
      roughness: 0.84,
      metalness: 0.0,
    }),
    wallExterior: new THREE.MeshStandardMaterial({
      color: 0xd8d0c4,
      roughness: 0.85,
      metalness: 0.02,
    }),
    wallMamad: new THREE.MeshStandardMaterial({
      map: plasterTex,
      color: 0xe4dfd6,
      roughness: 0.86,
      metalness: 0.02,
    }),
    ceiling: new THREE.MeshStandardMaterial({
      color: 0xf4f1eb,
      roughness: 0.92,
      metalness: 0.0,
    }),
    baseboard: new THREE.MeshStandardMaterial({
      color: 0xd1c7b8,
      roughness: 0.42,
      metalness: 0.04,
    }),
    // Floors (clonable repeat per room)
    makePorcelainFloor(wMeters, hMeters) {
      const cTex = toTexture(porcelainColor, wMeters, hMeters, true);
      const rTex = toTexture(porcelainRough, wMeters, hMeters, false);
      return new THREE.MeshStandardMaterial({
        map: cTex,
        roughnessMap: rTex,
        roughness: 0.85,
        metalness: 0.06,
        envMapIntensity: 0.9,
      });
    },
    makeWetFloor(wMeters, hMeters) {
      const cTex = toTexture(wetFloorColor, wMeters / 0.6, hMeters / 0.6, true);
      return new THREE.MeshStandardMaterial({
        map: cTex,
        roughness: 0.66,
        metalness: 0.04,
      });
    },
    makeBathWall(wMeters, hMeters) {
      const cTex = toTexture(bathWallColor, wMeters / 0.9, hMeters / 0.9, true);
      return new THREE.MeshStandardMaterial({
        map: cTex,
        roughness: 0.45,
        metalness: 0.04,
      });
    },
    makeDeckFloor(wMeters, hMeters) {
      const cTex = toTexture(deckColor, wMeters / 1.1, hMeters / 1.8, true);
      return new THREE.MeshStandardMaterial({
        map: cTex,
        roughness: 0.62,
        metalness: 0.03,
      });
    },
    // Metals & Glass
    aluminumDark: new THREE.MeshStandardMaterial({
      color: 0x22252a,
      roughness: 0.32,
      metalness: 0.78,
    }),
    brushedBrass: new THREE.MeshStandardMaterial({
      color: 0xc5a265,
      roughness: 0.28,
      metalness: 0.86,
    }),
    chrome: new THREE.MeshStandardMaterial({
      color: 0xdde2e6,
      roughness: 0.16,
      metalness: 0.92,
    }),
    stainless: new THREE.MeshStandardMaterial({
      color: 0xbac0c6,
      roughness: 0.3,
      metalness: 0.82,
    }),
    glassClear: new THREE.MeshPhysicalMaterial({
      color: 0xdff1f6,
      transparent: true,
      opacity: 0.24,
      roughness: 0.06,
      metalness: 0.08,
      reflectivity: 0.9,
      depthWrite: false,
    }),
    glassFrosted: new THREE.MeshPhysicalMaterial({
      color: 0xe6eff2,
      transparent: true,
      opacity: 0.68,
      roughness: 0.55,
      metalness: 0.02,
    }),
    glassBalcony: new THREE.MeshPhysicalMaterial({
      color: 0xc9e5ee,
      transparent: true,
      opacity: 0.28,
      roughness: 0.08,
      metalness: 0.12,
      depthWrite: false,
    }),
    mirror: new THREE.MeshStandardMaterial({
      color: 0xdce4ea,
      roughness: 0.04,
      metalness: 0.96,
      envMapIntensity: 1.4,
    }),
    // Doors & Joinery
    doorInterior: new THREE.MeshStandardMaterial({
      color: 0xebe6dd,
      roughness: 0.42,
      metalness: 0.03,
    }),
    doorEntrance: new THREE.MeshStandardMaterial({
      map: walnutTex,
      color: 0x3f332c,
      roughness: 0.45,
      metalness: 0.12,
    }),
    doorMamad: new THREE.MeshStandardMaterial({
      color: 0xd8dce0,
      roughness: 0.36,
      metalness: 0.48,
    }),
    closetFront: new THREE.MeshStandardMaterial({
      color: 0xe9e3d8,
      roughness: 0.44,
      metalness: 0.03,
    }),
    kitchenCabinet: new THREE.MeshStandardMaterial({
      color: 0xd8cfc2, // warm Semel/Avivi cashmere-greige
      roughness: 0.38,
      metalness: 0.04,
    }),
    kitchenTallWalnut: new THREE.MeshStandardMaterial({
      map: walnutTex,
      color: 0x6c513e,
      roughness: 0.42,
      metalness: 0.05,
    }),
    marbleQuartz: new THREE.MeshStandardMaterial({
      map: toTexture(marbleColor, 1.5, 1.5),
      roughness: 0.18,
      metalness: 0.05,
      envMapIntensity: 1.0,
    }),
    oak: new THREE.MeshStandardMaterial({
      map: oakTex,
      roughness: 0.48,
      metalness: 0.04,
    }),
    flutedOak: new THREE.MeshStandardMaterial({
      map: flutedOakTex,
      roughness: 0.52,
      metalness: 0.04,
    }),
    walnut: new THREE.MeshStandardMaterial({
      map: walnutTex,
      roughness: 0.44,
      metalness: 0.06,
    }),
    // Textiles & Soft Furnishings
    boucle: new THREE.MeshStandardMaterial({
      map: boucleTex,
      roughness: 0.92,
      metalness: 0.0,
    }),
    boucleWarm: new THREE.MeshStandardMaterial({
      map: boucleTex,
      color: 0xe3d8c7,
      roughness: 0.92,
      metalness: 0.0,
    }),
    sageLinen: new THREE.MeshStandardMaterial({
      map: sageLinenTex,
      roughness: 0.88,
      metalness: 0.0,
    }),
    whiteLinen: new THREE.MeshStandardMaterial({
      color: 0xf7f6f2,
      roughness: 0.86,
      metalness: 0.0,
    }),
    rug: new THREE.MeshStandardMaterial({
      map: rugTex,
      roughness: 0.95,
      metalness: 0.0,
    }),
    curtainSheer: new THREE.MeshStandardMaterial({
      color: 0xf8f5ef,
      transparent: true,
      opacity: 0.68,
      roughness: 0.9,
      side: THREE.DoubleSide,
    }),
    ceramicWhite: new THREE.MeshStandardMaterial({
      color: 0xf9fafb,
      roughness: 0.14,
      metalness: 0.04,
    }),
    blackGlass: new THREE.MeshStandardMaterial({
      color: 0x111317,
      roughness: 0.08,
      metalness: 0.35,
    }),
    foliage: new THREE.MeshStandardMaterial({
      color: 0x4b6e49,
      roughness: 0.72,
      metalness: 0.0,
    }),
    foliageLight: new THREE.MeshStandardMaterial({
      color: 0x628759,
      roughness: 0.7,
      metalness: 0.0,
    }),
    terracottaPot: new THREE.MeshStandardMaterial({
      color: 0xc2b5a3,
      roughness: 0.78,
      metalness: 0.02,
    }),
    ledWarm: new THREE.MeshStandardMaterial({
      color: 0xfff4df,
      emissive: 0xffd599,
      emissiveIntensity: 1.6,
      roughness: 0.2,
    }),
    tvScreen: new THREE.MeshStandardMaterial({
      map: toTexture(makeArtCanvas('tv'), 1, 1),
      emissiveMap: toTexture(makeArtCanvas('tv'), 1, 1),
      emissive: 0xffffff,
      emissiveIntensity: 0.32,
      roughness: 0.1,
      metalness: 0.15,
    }),
    artArch: new THREE.MeshStandardMaterial({
      map: toTexture(makeArtCanvas('arch'), 1, 1),
      roughness: 0.65,
    }),
    artBotanical: new THREE.MeshStandardMaterial({
      map: toTexture(makeArtCanvas('botanical'), 1, 1),
      roughness: 0.65,
    }),
  };
}
