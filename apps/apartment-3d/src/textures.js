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
  tex.anisotropy = 12;
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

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
  // 1. 1024px Large-Format 100x100cm Porcelain Granite (Warm Sand Travertine) + Bump + Roughness
  const porcelainColor = makeCanvas(1024, 1024, (ctx, w, h) => {
    const rand = mulberry32(101);
    ctx.fillStyle = '#ddd3c4';
    ctx.fillRect(0, 0, w, h);

    // Multi-scale organic travertine clouding
    for (let i = 0; i < 110; i++) {
      const x = rand() * w, y = rand() * h;
      const r = 60 + rand() * 210;
      const g = ctx.createRadialGradient(x, y, 4, x, y, r);
      const tone = rand() > 0.48 ? 'rgba(196,184,166,0.22)' : 'rgba(242,235,224,0.24)';
      g.addColorStop(0, tone);
      g.addColorStop(1, 'rgba(221,211,196,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    // Delicate natural limestone veins
    for (let v = 0; v < 26; v++) {
      ctx.strokeStyle = v % 3 === 0 ? 'rgba(162,149,131,0.24)' : 'rgba(248,243,235,0.22)';
      ctx.lineWidth = 1.0 + rand() * 2.8;
      ctx.beginPath();
      let x = rand() * w, y = rand() * h;
      ctx.moveTo(x, y);
      for (let s = 0; s < 6; s++) {
        x += (rand() - 0.35) * 160;
        y += (rand() - 0.5) * 90;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    // Fine mineral micro-grain
    for (let i = 0; i < 5500; i++) {
      ctx.fillStyle = rand() > 0.5 ? 'rgba(145,134,118,0.12)' : 'rgba(255,251,245,0.14)';
      ctx.fillRect(rand() * w, rand() * h, 1.8, 1.8);
    }
    // Rectified 2mm porcelain joint
    ctx.strokeStyle = '#aba090';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, w - 4, h - 4);
  });

  const porcelainBump = makeCanvas(1024, 1024, (ctx, w, h) => {
    const rand = mulberry32(102);
    ctx.fillStyle = '#dcdcdc';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 3500; i++) {
      const v = 212 + Math.floor((rand() - 0.5) * 18);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(rand() * w, rand() * h, 3, 3);
    }
    // Physically recessed grout seam
    ctx.strokeStyle = '#282828';
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, w - 6, h - 6);
  });

  const porcelainRough = makeCanvas(1024, 1024, (ctx, w, h) => {
    const rand = mulberry32(103);
    ctx.fillStyle = '#3c3c3c'; // sleek satin-polished porcelain (~0.24 roughness)
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 50; i++) {
      const x = rand() * w, y = rand() * h, r = 70 + rand() * 160;
      const g = ctx.createRadialGradient(x, y, 5, x, y, r);
      g.addColorStop(0, 'rgba(95,95,95,0.22)');
      g.addColorStop(1, 'rgba(60,60,60,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.strokeStyle = '#e5e5e5'; // matte grout joint
    ctx.lineWidth = 7;
    ctx.strokeRect(3.5, 3.5, w - 7, h - 7);
  });

  // 2. Wet Rooms Anti-Slip Stone Porcelain 60x60 + Bump
  const wetFloorColor = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(202);
    ctx.fillStyle = '#bdb8ae';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 55; i++) {
      const x = rand() * w, y = rand() * h, r = 30 + rand() * 85;
      const g = ctx.createRadialGradient(x, y, 2, x, y, r);
      g.addColorStop(0, rand() > 0.5 ? 'rgba(150,145,137,0.26)' : 'rgba(212,208,200,0.22)');
      g.addColorStop(1, 'rgba(189,184,174,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    for (let i = 0; i < 3200; i++) {
      ctx.fillStyle = 'rgba(105,100,95,0.16)';
      ctx.fillRect(rand() * w, rand() * h, 1.5, 1.5);
    }
    ctx.strokeStyle = '#8b867e';
    ctx.lineWidth = 3.5;
    ctx.strokeRect(1.75, 1.75, w - 3.5, h - 3.5);
  });

  const wetBump = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(203);
    ctx.fillStyle = '#cccccc';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 4000; i++) {
      const v = 195 + Math.floor((rand() - 0.5) * 32);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(rand() * w, rand() * h, 2, 2);
    }
    ctx.strokeStyle = '#252525';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, w - 4, h - 4);
  });

  // 3. Bathroom Wall Limestone 60x120
  const bathWallColor = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(209);
    ctx.fillStyle = '#dfd8cc';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 45; i++) {
      const x = rand() * w, y = rand() * h, r = 45 + rand() * 95;
      const g = ctx.createRadialGradient(x, y, 2, x, y, r);
      g.addColorStop(0, 'rgba(190,181,168,0.24)');
      g.addColorStop(1, 'rgba(223,216,204,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.strokeStyle = '#b4ac9f';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2);
    ctx.moveTo(0, 0); ctx.lineTo(w, 0);
    ctx.moveTo(0, 0); ctx.lineTo(0, h);
    ctx.stroke();
  });

  // 4. 1024px Balcony Teak Wood-Look Decking + Deep Groove Bump
  const deckColor = makeCanvas(1024, 1024, (ctx, w, h) => {
    const rand = mulberry32(303);
    const planks = 6;
    const pw = w / planks;
    for (let p = 0; p < planks; p++) {
      const baseHue = 28 + (rand() - 0.5) * 4.5;
      const baseLit = 38 + (rand() - 0.5) * 7;
      ctx.fillStyle = `hsl(${baseHue}, 37%, ${baseLit}%)`;
      ctx.fillRect(p * pw, 0, pw, h);
      // Warm brushed grain streaks & knots
      for (let g = 0; g < 85; g++) {
        const gx = p * pw + rand() * pw;
        ctx.strokeStyle = rand() > 0.45 ? 'rgba(48,26,10,0.25)' : 'rgba(210,170,122,0.18)';
        ctx.lineWidth = 1.0 + rand() * 2.8;
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.bezierCurveTo(gx + (rand() - 0.5) * 10, h * 0.33, gx + (rand() - 0.5) * 10, h * 0.66, gx, h);
        ctx.stroke();
      }
      // Subtle board bevel shadow & dark gap
      const bevel = ctx.createLinearGradient(p * pw, 0, p * pw + 12, 0);
      bevel.addColorStop(0, 'rgba(25,15,8,0.65)');
      bevel.addColorStop(1, 'rgba(25,15,8,0)');
      ctx.fillStyle = bevel;
      ctx.fillRect(p * pw, 0, 12, h);

      ctx.fillStyle = '#26180d';
      ctx.fillRect(p * pw, 0, 5, h);
      const jy = ((p * 347 + 180) % (h - 80)) + 40;
      ctx.fillRect(p * pw, jy, pw, 4);
    }
  });

  const deckBump = makeCanvas(1024, 1024, (ctx, w, h) => {
    const rand = mulberry32(304);
    ctx.fillStyle = '#d4d4d4';
    ctx.fillRect(0, 0, w, h);
    const planks = 6, pw = w / planks;
    for (let p = 0; p < planks; p++) {
      for (let g = 0; g < 60; g++) {
        const gx = p * pw + rand() * pw;
        ctx.strokeStyle = rand() > 0.5 ? 'rgba(160,160,160,0.35)' : 'rgba(235,235,235,0.3)';
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
      }
      ctx.fillStyle = '#181818';
      ctx.fillRect(p * pw, 0, 7, h);
      const jy = ((p * 347 + 180) % (h - 80)) + 40;
      ctx.fillRect(p * pw, jy, pw, 5);
    }
  });

  // 5. 1024px Infinity / Caesarstone Taj Mahal Veined Marble Quartz
  const marbleColor = makeCanvas(1024, 1024, (ctx, w, h) => {
    const rand = mulberry32(404);
    ctx.fillStyle = '#f3efe8';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 45; i++) {
      const x = rand() * w, y = rand() * h, r = 90 + rand() * 210;
      const g = ctx.createRadialGradient(x, y, 4, x, y, r);
      g.addColorStop(0, 'rgba(218,207,190,0.24)');
      g.addColorStop(1, 'rgba(243,239,232,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    for (let v = 0; v < 28; v++) {
      ctx.strokeStyle = v % 3 === 0 ? 'rgba(168,146,116,0.36)' : 'rgba(145,142,138,0.24)';
      ctx.lineWidth = v % 5 === 0 ? 3.8 : 1.4;
      ctx.beginPath();
      let x = -40 + rand() * (w * 0.55), y = rand() * h;
      ctx.moveTo(x, y);
      for (let s = 0; s < 10; s++) {
        x += 65 + rand() * 85;
        y += (rand() - 0.42) * 85;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  });

  // 6. High-Res Oak, 3D-Bump Fluted Oak & Smoked Walnut
  function makeWoodCanvas(seed, baseHex, darkStroke, lightStroke, fluted = false) {
    return makeCanvas(512, 512, (ctx, w, h) => {
      const rand = mulberry32(seed);
      ctx.fillStyle = baseHex;
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 210; i++) {
        const x = rand() * w;
        ctx.strokeStyle = rand() > 0.4 ? darkStroke : lightStroke;
        ctx.lineWidth = 0.8 + rand() * 2.4;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.bezierCurveTo(x + (rand() - 0.5) * 16, h * 0.3, x + (rand() - 0.5) * 16, h * 0.7, x, h);
        ctx.stroke();
      }
      if (fluted) {
        const slats = 24, sw = w / slats;
        for (let s = 0; s < slats; s++) {
          const sx = s * sw;
          const grad = ctx.createLinearGradient(sx, 0, sx + sw, 0);
          grad.addColorStop(0, 'rgba(16,9,4,0.58)');
          grad.addColorStop(0.16, 'rgba(255,244,226,0.12)');
          grad.addColorStop(0.75, 'rgba(0,0,0,0.06)');
          grad.addColorStop(1, 'rgba(16,9,4,0.55)');
          ctx.fillStyle = grad;
          ctx.fillRect(sx, 0, sw, h);
        }
      }
    });
  }

  const flutedBump = toTexture(makeCanvas(512, 512, (ctx, w, h) => {
    const slats = 24, sw = w / slats;
    for (let s = 0; s < slats; s++) {
      const sx = s * sw;
      const g = ctx.createLinearGradient(sx, 0, sx + sw, 0);
      g.addColorStop(0, '#101010');
      g.addColorStop(0.18, '#f0f0f0');
      g.addColorStop(0.82, '#e8e8e8');
      g.addColorStop(1, '#101010');
      ctx.fillStyle = g;
      ctx.fillRect(sx, 0, sw, h);
    }
  }), 2, 1, false);

  const oakTex = toTexture(makeWoodCanvas(501, '#b58d63', 'rgba(84,52,24,0.22)', 'rgba(232,205,170,0.20)'), 1, 1);
  const flutedOakTex = toTexture(makeWoodCanvas(502, '#a3794f', 'rgba(65,38,16,0.24)', 'rgba(225,194,155,0.18)', true), 2, 1);
  const walnutTex = toTexture(makeWoodCanvas(503, '#4f382a', 'rgba(24,14,8,0.32)', 'rgba(136,100,76,0.22)'), 1, 1);

  // 7. Tactile Woven Bouclé & Sage Linen & Textured Rug (with matching Bump!)
  const boucleColorCanvas = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(601);
    ctx.fillStyle = '#e5ddd1';
    ctx.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 3) {
      for (let x = 0; x < w; x += 3) {
        const d = (rand() - 0.5) * 26;
        ctx.fillStyle = `rgb(${227 + d},${219 + d},${206 + d})`;
        ctx.fillRect(x, y, 2.8, 2.8);
      }
    }
  });
  const boucleBumpCanvas = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(611);
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 3) {
      for (let x = 0; x < w; x += 3) {
        const v = 128 + Math.floor((rand() - 0.5) * 110);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(x, y, 2.6, 2.6);
      }
    }
  });
  const boucleTex = toTexture(boucleColorCanvas, 5, 5);
  const boucleBump = toTexture(boucleBumpCanvas, 5, 5, false);

  const rugTex = toTexture(makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(602);
    ctx.fillStyle = '#c4cec5';
    ctx.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 4) {
      ctx.fillStyle = y % 8 === 0 ? 'rgba(142,156,145,0.28)' : 'rgba(234,238,232,0.26)';
      ctx.fillRect(0, y, w, 2);
    }
    for (let x = 0; x < w; x += 4) {
      ctx.fillStyle = 'rgba(136,148,140,0.16)';
      ctx.fillRect(x, 0, 1.5, h);
    }
    ctx.strokeStyle = 'rgba(112,126,116,0.42)';
    ctx.lineWidth = 10;
    ctx.strokeRect(24, 24, w - 48, h - 48);
    for (let i = 0; i < 5000; i++) {
      ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.14)' : 'rgba(84,96,88,0.14)';
      ctx.fillRect(rand() * w, rand() * h, 2, 2);
    }
  }), 1, 1);

  const sageLinenTex = toTexture(makeCanvas(256, 256, (ctx, w, h) => {
    const rand = mulberry32(603);
    ctx.fillStyle = '#b1c4b6';
    ctx.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 2) {
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fillRect(0, y, w, 1);
    }
    for (let i = 0; i < 2000; i++) {
      ctx.fillStyle = rand() > 0.5 ? 'rgba(88,110,95,0.12)' : 'rgba(240,248,242,0.11)';
      ctx.fillRect(rand() * w, rand() * h, 1.5, 1.5);
    }
  }), 3, 3);

  // 8. Venetian Architectural Wall Plaster + Subtle Relief Bump
  const plasterTex = toTexture(makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(701);
    ctx.fillStyle = '#efeae1';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 40; i++) {
      const x = rand() * w, y = rand() * h, r = 50 + rand() * 120;
      const g = ctx.createRadialGradient(x, y, 2, x, y, r);
      g.addColorStop(0, rand() > 0.5 ? 'rgba(225,217,204,0.16)' : 'rgba(252,250,245,0.16)');
      g.addColorStop(1, 'rgba(239,234,225,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    for (let i = 0; i < 5000; i++) {
      const v = 235 + Math.floor((rand() - 0.5) * 14);
      ctx.fillStyle = `rgb(${v},${v - 3},${v - 8})`;
      ctx.fillRect(rand() * w, rand() * h, 2, 2);
    }
  }), 4, 4);

  const plasterBump = toTexture(makeCanvas(256, 256, (ctx, w, h) => {
    const rand = mulberry32(702);
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 3500; i++) {
      const v = 128 + Math.floor((rand() - 0.5) * 32);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(rand() * w, rand() * h, 2, 2);
    }
  }), 4, 4, false);

  // 9. Realistic Botanical Leaf Blade Texture (with alpha silhouette & central vein!)
  const leafTex = toTexture(makeCanvas(256, 256, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const g = ctx.createLinearGradient(w * 0.3, h, w * 0.7, 0);
    g.addColorStop(0, '#365634');
    g.addColorStop(0.55, '#4b7146');
    g.addColorStop(1, '#688d5b');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(w * 0.5, h * 0.96);
    ctx.bezierCurveTo(w * 0.12, h * 0.72, w * 0.16, h * 0.22, w * 0.5, h * 0.04);
    ctx.bezierCurveTo(w * 0.84, h * 0.22, w * 0.88, h * 0.72, w * 0.5, h * 0.96);
    ctx.closePath();
    ctx.fill();
    // Central spine & lateral leaf veins
    ctx.strokeStyle = 'rgba(182,210,162,0.45)';
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(w * 0.5, h * 0.94); ctx.lineTo(w * 0.5, h * 0.12); ctx.stroke();
    ctx.lineWidth = 2;
    for (let i = 0; i < 5; i++) {
      const vy = h * (0.26 + i * 0.13);
      ctx.beginPath();
      ctx.moveTo(w * 0.5, vy + 14); ctx.quadraticCurveTo(w * 0.34, vy, w * 0.25, vy - 12);
      ctx.moveTo(w * 0.5, vy + 14); ctx.quadraticCurveTo(w * 0.66, vy, w * 0.75, vy - 12);
      ctx.stroke();
    }
  }), 1, 1);
  leafTex.wrapS = leafTex.wrapT = THREE.ClampToEdgeWrapping;

  // 10. Soft Baked Contact Shadow / Ambient Occlusion Decals (grounds all furniture!)
  const aoRoundTex = new THREE.CanvasTexture(makeCanvas(256, 256, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, w * 0.08, w / 2, h / 2, w * 0.49);
    g.addColorStop(0, 'rgba(26, 20, 14, 0.52)');
    g.addColorStop(0.55, 'rgba(26, 20, 14, 0.24)');
    g.addColorStop(1, 'rgba(26, 20, 14, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }));

  const aoRectTex = new THREE.CanvasTexture(makeCanvas(256, 256, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.filter = 'blur(22px)';
    ctx.fillStyle = 'rgba(24, 18, 12, 0.46)';
    ctx.fillRect(36, 36, w - 72, h - 72);
  }));

  // 11. Minimalist Architectural Wall Art & TV Ambient Gallery Display
  function makeArtCanvas(style) {
    return makeCanvas(512, 340, (ctx, w, h) => {
      if (style === 'tv') {
        const g = ctx.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, '#16212a');
        g.addColorStop(0.52, '#2a414a');
        g.addColorStop(1, '#d39f6c');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
        const sunG = ctx.createRadialGradient(w * 0.72, h * 0.34, 8, w * 0.72, h * 0.34, 88);
        sunG.addColorStop(0, 'rgba(255,232,196,0.95)');
        sunG.addColorStop(0.45, 'rgba(235,176,118,0.35)');
        sunG.addColorStop(1, 'rgba(235,176,118,0)');
        ctx.fillStyle = sunG;
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#1e2c33';
        ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(0, h * 0.65); ctx.quadraticCurveTo(w * 0.35, h * 0.44, w * 0.65, h * 0.72); ctx.lineTo(w, h * 0.56); ctx.lineTo(w, h); ctx.fill();
        ctx.fillStyle = '#121b20';
        ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(0, h * 0.78); ctx.quadraticCurveTo(w * 0.5, h * 0.68, w, h * 0.82); ctx.lineTo(w, h); ctx.fill();
      } else if (style === 'arch') {
        ctx.fillStyle = '#f2ece0';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#c48a62';
        ctx.beginPath(); ctx.arc(w * 0.5, h * 0.55, 102, Math.PI, 0); ctx.lineTo(w * 0.5 + 102, h * 0.88); ctx.lineTo(w * 0.5 - 102, h * 0.88); ctx.fill();
        ctx.fillStyle = '#2d4036';
        ctx.beginPath(); ctx.arc(w * 0.34, h * 0.36, 46, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#252a27'; ctx.lineWidth = 2.5;
        ctx.strokeRect(24, 24, w - 48, h - 48);
      } else {
        ctx.fillStyle = '#eee8dd';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#748d7e';
        ctx.fillRect(60, 45, 165, 250);
        ctx.fillStyle = '#d4bea0';
        ctx.beginPath(); ctx.arc(340, 170, 92, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#38403a'; ctx.lineWidth = 3.5;
        ctx.beginPath(); ctx.moveTo(140, 290); ctx.quadraticCurveTo(250, 120, 420, 75); ctx.stroke();
      }
    });
  }

  // Oven digital display texture
  const ovenFrontTex = toTexture(makeCanvas(256, 256, (ctx, w, h) => {
    ctx.fillStyle = '#131519';
    ctx.fillRect(0, 0, w, h);
    // Subtle top control bar + warm LED clock
    ctx.fillStyle = '#1d2026';
    ctx.fillRect(0, 0, w, 46);
    ctx.fillStyle = '#e5edf5';
    ctx.font = 'bold 18px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('18:30', w / 2, 30);
    // Glossy inner window frame
    ctx.strokeStyle = '#2e333c';
    ctx.lineWidth = 4;
    ctx.strokeRect(26, 72, w - 52, h - 98);
    // Subtle dark glass reflection gradient
    const g = ctx.createLinearGradient(26, 72, w - 26, h - 26);
    g.addColorStop(0, 'rgba(255,255,255,0.08)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.01)');
    g.addColorStop(1, 'rgba(255,255,255,0.05)');
    ctx.fillStyle = g;
    ctx.fillRect(28, 74, w - 56, h - 102);
  }), 1, 1);

  // 14. Official Permit Facade: Natural White-Beige Ashlar Stone (אבן טבעית צוק בז' גוון לבן)
  const stoneFacadeColor = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(1401);
    ctx.fillStyle = '#e7e0d4';
    ctx.fillRect(0, 0, w, h);
    const rows = 8;
    const rowH = h / rows;
    for (let r = 0; r < rows; r++) {
      const y = r * rowH;
      const cols = 4;
      const offset = (r % 2) * (w / cols / 2);
      for (let c = -1; c <= cols; c++) {
        const x = c * (w / cols) + offset;
        const bw = w / cols;
        const shade = Math.floor((rand() - 0.5) * 16);
        ctx.fillStyle = `rgb(${232 + shade}, ${225 + shade}, ${213 + shade})`;
        ctx.fillRect(x + 1.5, y + 1.5, bw - 3, rowH - 3);
        // Subtle sawn limestone mineral grain
        for (let k = 0; k < 28; k++) {
          ctx.fillStyle = rand() > 0.5 ? 'rgba(182,172,156,0.14)' : 'rgba(255,252,246,0.16)';
          ctx.fillRect(x + 3 + rand() * (bw - 6), y + 3 + rand() * (rowH - 6), 3 + rand() * 8, 1.5);
        }
        ctx.strokeStyle = 'rgba(164,155,142,0.52)';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 1, y + 1, bw - 2, rowH - 2);
      }
    }
  });

  const stoneFacadeBump = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(1402);
    ctx.fillStyle = '#dcdcdc';
    ctx.fillRect(0, 0, w, h);
    const rows = 8;
    const rowH = h / rows;
    for (let r = 0; r < rows; r++) {
      const y = r * rowH;
      const cols = 4;
      const offset = (r % 2) * (w / cols / 2);
      for (let c = -1; c <= cols; c++) {
        const x = c * (w / cols) + offset;
        const bw = w / cols;
        for (let k = 0; k < 24; k++) {
          const v = 205 + Math.floor((rand() - 0.5) * 28);
          ctx.fillStyle = `rgb(${v},${v},${v})`;
          ctx.fillRect(x + rand() * bw, y + rand() * rowH, 4, 2);
        }
        ctx.strokeStyle = '#383838';
        ctx.lineWidth = 2.6;
        ctx.strokeRect(x + 1, y + 1, bw - 2, rowH - 2);
      }
    }
  });

  // 15. RAL 9018 Light Anodized Aluminum Cladding Panels (לוחות פח אלומיניום אנודייז בהיר)
  const alumLightColor = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(1501);
    ctx.fillStyle = '#d3d6da';
    ctx.fillRect(0, 0, w, h);
    // Fine horizontal brushed anodized grain
    for (let y = 0; y < h; y += 2) {
      const a = 0.025 + rand() * 0.035;
      ctx.fillStyle = rand() > 0.5 ? `rgba(255,255,255,${a})` : `rgba(110,118,128,${a})`;
      ctx.fillRect(0, y, w, 1.5);
    }
    // Crisp architectural cassette panel reveal joints (2x2 panels per tile)
    ctx.strokeStyle = 'rgba(72,78,86,0.42)';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, w / 2 - 3, h / 2 - 3);
    ctx.strokeRect(w / 2 + 1.5, 1.5, w / 2 - 3, h / 2 - 3);
    ctx.strokeRect(1.5, h / 2 + 1.5, w / 2 - 3, h / 2 - 3);
    ctx.strokeRect(w / 2 + 1.5, h / 2 + 1.5, w / 2 - 3, h / 2 - 3);
  });

  // 16. Oak Wood-Look Balcony Soffit Cladding (חיפוי דמוי עץ - אלון)
  const oakSoffitColor = makeCanvas(512, 512, (ctx, w, h) => {
    const rand = mulberry32(1601);
    ctx.fillStyle = '#b98f5f';
    ctx.fillRect(0, 0, w, h);
    const slats = 12;
    const sw = w / slats;
    for (let i = 0; i < slats; i++) {
      const x = i * sw;
      const d = Math.floor((rand() - 0.5) * 18);
      ctx.fillStyle = `rgb(${184 + d}, ${141 + d}, ${94 + d})`;
      ctx.fillRect(x + 2, 0, sw - 4, h);
      for (let g = 0; g < 18; g++) {
        ctx.fillStyle = rand() > 0.5 ? 'rgba(92,62,34,0.12)' : 'rgba(232,196,152,0.12)';
        ctx.fillRect(x + 3 + rand() * (sw - 6), 0, 1.5, h);
      }
      ctx.fillStyle = '#3b2b1d';
      ctx.fillRect(x, 0, 2.5, h);
    }
  });

  return {
    // Architectural
    wallInterior: new THREE.MeshStandardMaterial({
      map: plasterTex,
      bumpMap: plasterBump,
      bumpScale: 0.004,
      color: 0xeee8de,
      roughness: 0.88,
      metalness: 0.0,
    }),
    wallAccent: new THREE.MeshStandardMaterial({
      map: plasterTex,
      bumpMap: plasterBump,
      bumpScale: 0.005,
      color: 0xd9d0c2,
      roughness: 0.84,
      metalness: 0.0,
    }),
    wallExterior: new THREE.MeshStandardMaterial({
      map: plasterTex,
      color: 0xd8d0c4,
      roughness: 0.86,
      metalness: 0.02,
    }),
    // Official Arkhod Architects Facade Materials (מקרא חומרי גמר)
    stoneFacade: new THREE.MeshStandardMaterial({
      map: toTexture(stoneFacadeColor, 3.2, 3.2, true),
      bumpMap: toTexture(stoneFacadeBump, 3.2, 3.2, false),
      bumpScale: 0.012,
      roughness: 0.84,
      metalness: 0.02,
    }),
    makeStoneFacade(wMeters, hMeters) {
      return new THREE.MeshStandardMaterial({
        map: toTexture(stoneFacadeColor, Math.max(0.5, wMeters / 2.2), Math.max(0.5, hMeters / 2.2), true),
        bumpMap: toTexture(stoneFacadeBump, Math.max(0.5, wMeters / 2.2), Math.max(0.5, hMeters / 2.2), false),
        bumpScale: 0.012,
        roughness: 0.84,
        metalness: 0.02,
      });
    },
    anodizedAlumLight: new THREE.MeshStandardMaterial({
      map: toTexture(alumLightColor, 2.2, 1.4, true),
      roughness: 0.34,
      metalness: 0.56,
    }),
    alumFasciaDark: new THREE.MeshStandardMaterial({
      color: 0x222428, // RAL 9017 Dark Charcoal Aluminum
      roughness: 0.32,
      metalness: 0.72,
    }),
    klilOnyx: new THREE.MeshStandardMaterial({
      color: 0x181a1e, // Klil Onyx Black 66
      roughness: 0.24,
      metalness: 0.84,
    }),
    balconyOakSoffit: new THREE.MeshStandardMaterial({
      map: toTexture(oakSoffitColor, 1.8, 2.2, true),
      roughness: 0.54,
      metalness: 0.04,
    }),
    penthouseOakRail: new THREE.MeshStandardMaterial({
      map: toTexture(oakSoffitColor, 4.0, 1.0, true),
      color: 0xd8c3a2,
      roughness: 0.56,
      metalness: 0.06,
    }),
    wallMamad: new THREE.MeshStandardMaterial({
      map: plasterTex,
      bumpMap: plasterBump,
      bumpScale: 0.004,
      color: 0xe6e1d8,
      roughness: 0.86,
      metalness: 0.02,
    }),
    ceiling: new THREE.MeshStandardMaterial({
      color: 0xf5f2ec,
      roughness: 0.92,
      metalness: 0.0,
    }),
    baseboard: new THREE.MeshStandardMaterial({
      color: 0xd0c6b7,
      roughness: 0.36,
      metalness: 0.04,
    }),
    // Floors (clonable repeat per room with physical clearcoat & bump!)
    makePorcelainFloor(wMeters, hMeters) {
      const cTex = toTexture(porcelainColor, wMeters, hMeters, true);
      const bTex = toTexture(porcelainBump, wMeters, hMeters, false);
      const rTex = toTexture(porcelainRough, wMeters, hMeters, false);
      return new THREE.MeshPhysicalMaterial({
        map: cTex,
        bumpMap: bTex,
        bumpScale: 0.006,
        roughnessMap: rTex,
        roughness: 0.72,
        metalness: 0.04,
        clearcoat: 0.38,
        clearcoatRoughness: 0.18,
        envMapIntensity: 1.05,
      });
    },
    makeWetFloor(wMeters, hMeters) {
      const cTex = toTexture(wetFloorColor, wMeters / 0.6, hMeters / 0.6, true);
      const bTex = toTexture(wetBump, wMeters / 0.6, hMeters / 0.6, false);
      return new THREE.MeshStandardMaterial({
        map: cTex,
        bumpMap: bTex,
        bumpScale: 0.008,
        roughness: 0.62,
        metalness: 0.04,
      });
    },
    makeBathWall(wMeters, hMeters) {
      const cTex = toTexture(bathWallColor, wMeters / 0.9, hMeters / 0.9, true);
      return new THREE.MeshPhysicalMaterial({
        map: cTex,
        roughness: 0.38,
        metalness: 0.04,
        clearcoat: 0.22,
        clearcoatRoughness: 0.25,
      });
    },
    makeDeckFloor(wMeters, hMeters) {
      const cTex = toTexture(deckColor, wMeters / 1.1, hMeters / 1.8, true);
      const bTex = toTexture(deckBump, wMeters / 1.1, hMeters / 1.8, false);
      return new THREE.MeshStandardMaterial({
        map: cTex,
        bumpMap: bTex,
        bumpScale: 0.015,
        roughness: 0.58,
        metalness: 0.03,
      });
    },
    // Metals & Glass
    aluminumDark: new THREE.MeshStandardMaterial({
      color: 0x1e2126,
      roughness: 0.28,
      metalness: 0.82,
    }),
    brushedBrass: new THREE.MeshStandardMaterial({
      color: 0xc8a363,
      roughness: 0.24,
      metalness: 0.88,
    }),
    chrome: new THREE.MeshStandardMaterial({
      color: 0xe2e6ea,
      roughness: 0.12,
      metalness: 0.94,
    }),
    stainless: new THREE.MeshStandardMaterial({
      color: 0xbec4ca,
      roughness: 0.24,
      metalness: 0.86,
    }),
    glassClear: new THREE.MeshPhysicalMaterial({
      color: 0xe4f3f8,
      transparent: true,
      opacity: 0.22,
      roughness: 0.04,
      metalness: 0.08,
      reflectivity: 0.95,
      clearcoat: 1.0,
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
      color: 0xcfe7f0,
      transparent: true,
      opacity: 0.26,
      roughness: 0.05,
      metalness: 0.1,
      clearcoat: 0.9,
      depthWrite: false,
    }),
    mirror: new THREE.MeshPhysicalMaterial({
      color: 0xe0e8ee,
      roughness: 0.02,
      metalness: 0.98,
      clearcoat: 1.0,
      envMapIntensity: 1.6,
    }),
    // Doors & Joinery
    doorInterior: new THREE.MeshStandardMaterial({
      color: 0xebe6dd,
      roughness: 0.38,
      metalness: 0.03,
    }),
    doorEntrance: new THREE.MeshStandardMaterial({
      map: walnutTex,
      color: 0x3b2f28,
      roughness: 0.42,
      metalness: 0.12,
    }),
    doorMamad: new THREE.MeshStandardMaterial({
      color: 0xd6dade,
      roughness: 0.32,
      metalness: 0.52,
    }),
    closetFront: new THREE.MeshStandardMaterial({
      color: 0xe8e2d7,
      roughness: 0.40,
      metalness: 0.03,
    }),
    kitchenCabinet: new THREE.MeshPhysicalMaterial({
      color: 0xd7cec0,
      roughness: 0.34,
      metalness: 0.03,
      clearcoat: 0.16,
      clearcoatRoughness: 0.32,
    }),
    kitchenTallWalnut: new THREE.MeshStandardMaterial({
      map: walnutTex,
      color: 0x6a4e3b,
      roughness: 0.40,
      metalness: 0.05,
    }),
    marbleQuartz: new THREE.MeshPhysicalMaterial({
      map: toTexture(marbleColor, 1.4, 1.4),
      roughness: 0.14,
      metalness: 0.04,
      clearcoat: 0.58,
      clearcoatRoughness: 0.12,
      envMapIntensity: 1.15,
    }),
    oak: new THREE.MeshStandardMaterial({
      map: oakTex,
      roughness: 0.44,
      metalness: 0.04,
    }),
    flutedOak: new THREE.MeshStandardMaterial({
      map: flutedOakTex,
      bumpMap: flutedBump,
      bumpScale: 0.022,
      roughness: 0.48,
      metalness: 0.04,
    }),
    walnut: new THREE.MeshStandardMaterial({
      map: walnutTex,
      roughness: 0.38,
      metalness: 0.06,
    }),
    // Textiles & Soft Furnishings
    boucle: new THREE.MeshStandardMaterial({
      map: boucleTex,
      bumpMap: boucleBump,
      bumpScale: 0.012,
      roughness: 0.92,
      metalness: 0.0,
    }),
    boucleWarm: new THREE.MeshStandardMaterial({
      map: boucleTex,
      bumpMap: boucleBump,
      bumpScale: 0.012,
      color: 0xe0d5c4,
      roughness: 0.92,
      metalness: 0.0,
    }),
    sageLinen: new THREE.MeshStandardMaterial({
      map: sageLinenTex,
      bumpMap: boucleBump,
      bumpScale: 0.008,
      roughness: 0.88,
      metalness: 0.0,
    }),
    whiteLinen: new THREE.MeshStandardMaterial({
      color: 0xf6f4ef,
      bumpMap: boucleBump,
      bumpScale: 0.006,
      roughness: 0.86,
      metalness: 0.0,
    }),
    rug: new THREE.MeshStandardMaterial({
      map: rugTex,
      bumpMap: boucleBump,
      bumpScale: 0.016,
      roughness: 0.96,
      metalness: 0.0,
    }),
    curtainSheer: new THREE.MeshStandardMaterial({
      color: 0xfaf7f0,
      transparent: true,
      opacity: 0.62,
      roughness: 0.90,
      side: THREE.DoubleSide,
    }),
    ceramicWhite: new THREE.MeshPhysicalMaterial({
      color: 0xfafbfc,
      roughness: 0.10,
      metalness: 0.02,
      clearcoat: 0.65,
      clearcoatRoughness: 0.10,
    }),
    blackGlass: new THREE.MeshPhysicalMaterial({
      color: 0x101216,
      roughness: 0.05,
      metalness: 0.32,
      clearcoat: 0.9,
      clearcoatRoughness: 0.06,
    }),
    ovenFront: new THREE.MeshPhysicalMaterial({
      map: ovenFrontTex,
      roughness: 0.10,
      metalness: 0.25,
      clearcoat: 0.8,
    }),
    leafBotanical: new THREE.MeshStandardMaterial({
      map: leafTex,
      alphaTest: 0.42,
      side: THREE.DoubleSide,
      roughness: 0.48,
      metalness: 0.02,
    }),
    foliage: new THREE.MeshStandardMaterial({
      color: 0x456842,
      roughness: 0.72,
    }),
    foliageLight: new THREE.MeshStandardMaterial({
      color: 0x5d8254,
      roughness: 0.70,
    }),
    terracottaPot: new THREE.MeshStandardMaterial({
      color: 0xc2b5a3,
      bumpMap: plasterBump,
      bumpScale: 0.008,
      roughness: 0.78,
      metalness: 0.02,
    }),
    ledWarm: new THREE.MeshStandardMaterial({
      color: 0xfff6e5,
      emissive: 0xffd596,
      emissiveIntensity: 2.2, // triggers soft photographic bloom!
      roughness: 0.2,
    }),
    tvScreen: new THREE.MeshStandardMaterial({
      map: toTexture(makeArtCanvas('tv'), 1, 1),
      emissiveMap: toTexture(makeArtCanvas('tv'), 1, 1),
      emissive: 0xffffff,
      emissiveIntensity: 0.38,
      roughness: 0.08,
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
    aoRound: new THREE.MeshBasicMaterial({
      map: aoRoundTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.85,
    }),
    aoRect: new THREE.MeshBasicMaterial({
      map: aoRectTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.82,
    }),
  };
}
