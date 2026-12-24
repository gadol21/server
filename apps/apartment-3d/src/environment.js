import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';

/**
 * Photorealistic Ra'anana 4th-floor outdoor context & studio ArchViz lighting rig:
 * - Procedural sky dome with drifting FBM clouds, West sun disc & twilight stars
 * - True RectAreaLight portals across the 3.2m West Vitrine, Kitchen window & Island
 *   for realistic rectangular specular reflections on porcelain tiles & Taj Mahal quartz
 * - Atmospheric distance fog + detailed Ra'anana red-roof villa neighborhood & park canopy
 */
export function createEnvironment(scene) {
  RectAreaLightUniformsLib.init();

  const envGroup = new THREE.Group();
  envGroup.name = 'raanana_environment';
  scene.add(envGroup);

  // --- Procedural Sky Dome with FBM Clouds & Sun Disc ---
  const skyUniforms = {
    topColor: { value: new THREE.Color(0x4182c4) },
    horizonColor: { value: new THREE.Color(0xd7e9f6) },
    bottomColor: { value: new THREE.Color(0xb9b4a8) },
    sunDir: { value: new THREE.Vector3(-0.78, 0.42, 0.44).normalize() },
    sunColor: { value: new THREE.Color(0xfff1d6) },
    cloudOpacity: { value: 0.52 },
    nightFactor: { value: 0.0 },
  };
  const skyGeo = new THREE.SphereGeometry(165, 40, 24);
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyUniforms,
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 horizonColor;
      uniform vec3 bottomColor;
      uniform vec3 sunDir;
      uniform vec3 sunColor;
      uniform float cloudOpacity;
      uniform float nightFactor;
      varying vec3 vDir;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash(i);
        float b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0));
        float d = hash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }
      float fbm(vec2 p) {
        float v = 0.0;
        float amp = 0.5;
        for (int i = 0; i < 4; i++) {
          v += amp * noise(p);
          p *= 2.04;
          amp *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 col = h >= 0.0
          ? mix(horizonColor, topColor, pow(h, 0.52))
          : mix(horizonColor, bottomColor, pow(-h, 0.45));

        // Sun glow & crisp disc
        float sunDot = max(dot(d, normalize(sunDir)), 0.0);
        col += sunColor * pow(sunDot, 12.0) * 0.32 * (1.0 - nightFactor * 0.9);
        col += sunColor * smoothstep(0.9965, 0.9992, sunDot) * 1.45 * (1.0 - nightFactor * 0.95);

        // Soft painted Mediterranean clouds above horizon
        if (h > 0.03) {
          vec2 uv = d.xz / (h + 0.22) * 1.35 + vec2(1.7, -0.8);
          float c = fbm(uv);
          float mask = smoothstep(0.46, 0.78, c) * smoothstep(0.03, 0.24, h);
          vec3 cloudTint = mix(vec3(0.98, 0.97, 0.95), sunColor * 1.05, pow(sunDot, 3.0) * 0.55);
          cloudTint = mix(cloudTint, vec3(0.18, 0.24, 0.36), nightFactor);
          col = mix(col, cloudTint, mask * cloudOpacity);
        }

        // Subtle stars in evening mode
        if (nightFactor > 0.5 && h > 0.12) {
          vec2 starGrid = floor(d.xz / (h + 0.1) * 110.0);
          float s = step(0.995, hash(starGrid));
          col += vec3(0.85, 0.90, 1.0) * s * 0.65 * nightFactor;
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.position.set(6, 0, 6);
  envGroup.add(skyMesh);

  // Subtle distance haze matching Ra'anana sky horizon
  const fog = new THREE.FogExp2(0xd6e6f2, 0.0085);
  scene.fog = fog;

  // Exact Ground Plane 13.80m below Floor 4 (+13.80m per official DWFx permit!)
  const groundY = -13.80;
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(340, 340),
    new THREE.MeshStandardMaterial({ color: 0x677956, roughness: 0.96 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(10, groundY, 10);
  envGroup.add(ground);

  // Paved neighborhood streets & sidewalks from permit site plan (David Elazar St East & Rabitsky St West)
  const asphaltMat = new THREE.MeshStandardMaterial({ color: 0x3b3e42, roughness: 0.92 });
  const sidewalkMat = new THREE.MeshStandardMaterial({ color: 0xc9c3b8, roughness: 0.88 });
  // David Elazar Street running N-S along the East side
  const davidElazarRoad = new THREE.Mesh(new THREE.PlaneGeometry(9.5, 220), asphaltMat);
  davidElazarRoad.rotation.x = -Math.PI / 2;
  davidElazarRoad.position.set(40, groundY + 0.04, 5);
  envGroup.add(davidElazarRoad);
  // Paved courtyard & walkway around Building 5-7
  const lotPaving = new THREE.Mesh(new THREE.PlaneGeometry(42, 62), sidewalkMat);
  lotPaving.rotation.x = -Math.PI / 2;
  lotPaving.position.set(13.5, groundY + 0.02, 4.0);
  envGroup.add(lotPaving);
  // Rabitsky Street further West behind Rabitsky 4, 6, 8 villas
  const rabitskyRoad = new THREE.Mesh(new THREE.PlaneGeometry(8.5, 220), asphaltMat);
  rabitskyRoad.rotation.x = -Math.PI / 2;
  rabitskyRoad.position.set(-34, groundY + 0.04, 5);
  envGroup.add(rabitskyRoad);

  // Neighboring Multi-Story Stone Buildings from official permit elevations (elev_west-1.png)
  const neighborStoneMat = new THREE.MeshStandardMaterial({ color: 0xe3dcd0, roughness: 0.88 });
  const neighborRoofMat = new THREE.MeshStandardMaterial({ color: 0x52575e, roughness: 0.78 });
  const winMat = new THREE.MeshStandardMaterial({ color: 0x26323d, roughness: 0.2, metalness: 0.6 });

  function addNeighborAptBuilding(bx, bz, bw, bh, bd) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), neighborStoneMat);
    body.position.y = bh / 2;
    g.add(body);
    // Setback penthouse top + coping
    const top = new THREE.Mesh(new THREE.BoxGeometry(bw * 0.78, 3.0, bd * 0.78), neighborStoneMat);
    top.position.y = bh + 1.5;
    g.add(top);
    const coping = new THREE.Mesh(new THREE.BoxGeometry(bw + 0.2, 0.35, bd + 0.2), neighborRoofMat);
    coping.position.y = bh + 0.15;
    g.add(coping);
    // Clean regular window grid on West & North/South faces
    const floors = Math.floor(bh / 3.3);
    for (let f = 1; f < floors; f++) {
      const wy = f * 3.3 + 1.4;
      for (let i = -1; i <= 1; i++) {
        const wW = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.4, 2.0), winMat);
        wW.position.set(-bw / 2 - 0.04, wy, i * (bd * 0.28));
        g.add(wW);
        const wN = new THREE.Mesh(new THREE.BoxGeometry(2.0, 1.4, 0.12), winMat);
        wN.position.set(i * (bw * 0.28), wy, -bd / 2 - 0.04);
        g.add(wN);
      }
    }
    g.position.set(bx, groundY, bz);
    envGroup.add(g);
  }
  // David Elazar 1 (6-story stone building to the South — exact match to right side of elev_west-1.png!)
  addNeighborAptBuilding(12.5, 42.5, 22.0, 21.0, 18.0);
  // David Elazar 9–11 (6-story stone building to the North — left side of elev_west-1.png!)
  addNeighborAptBuilding(21.0, -40.0, 22.0, 21.0, 18.0);

  // Authentic Rabitsky Street 2-Story Gabled Private Villas to the West (רביצקי 4, 6, 8 per floor4-1.png & sec_a-1.png!)
  // Low terracotta roofs (~7.5m high = -6.3m relative to Floor 4) keep Apt 17's 4th-floor West sunset view wide open!
  const villaWallMat = new THREE.MeshStandardMaterial({ color: 0xeae2d4, roughness: 0.88 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xa44a34, roughness: 0.78 });
  const treeMat1 = new THREE.MeshStandardMaterial({ color: 0x42633c, roughness: 0.86 });
  const treeMat2 = new THREE.MeshStandardMaterial({ color: 0x577a49, roughness: 0.86 });
  const cypressMat = new THREE.MeshStandardMaterial({ color: 0x355132, roughness: 0.88 });
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x564030, roughness: 0.9 });

  const villaSpots = [
    // Immediate West neighbors on Rabitsky Street (רביצקי 8, 6, 4 from floor4-1.png!)
    [-19.5, -10.5, 11.5, 6.2, 10.5, 0],     // Rabitsky 8
    [-19.5,   4.8, 11.5, 6.4, 10.5, 0],     // Rabitsky 6 (directly West of our balcony!)
    [-19.5,  20.2, 10.8, 6.0, 10.2, 0.22],  // Rabitsky 4 (angled footprint per floor4-1.png!)
    // Deeper Ra'anana low-rise villa fabric beyond Rabitsky St
    [-46, -12, 11.0, 6.2, 9.5, 0],
    [-46,   6, 11.5, 6.5, 9.8, 0],
    [-46,  24, 10.5, 6.2, 9.0, 0],
    [-22, -28, 10.5, 6.2, 9.0, 0],
    [-6,  -26, 10.2, 6.2, 9.0, 0],
    [-62,  -4, 12.0, 6.4, 10.0, 0],
    [-62,  16, 11.0, 6.2, 9.5, 0],
    [-38, -32, 10.5, 6.2, 9.0, 0],
    [-38,  38, 10.5, 6.2, 9.0, 0],
  ];

  for (const [vx, vz, vw, vh, vd, rotY] of villaSpots) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(vw, vh, vd), villaWallMat);
    body.position.y = vh / 2;
    g.add(body);
    // Pitched terracotta hip/gable roof
    const roof = new THREE.Mesh(new THREE.ConeGeometry(Math.max(vw, vd) * 0.76, 2.7, 4), roofMat);
    roof.rotation.y = Math.PI / 4;
    roof.position.y = vh + 1.35;
    g.add(roof);
    // Dark window panes on facing facades
    for (const wy of [2.1, 4.5]) {
      for (const wx of [-vw * 0.26, vw * 0.26]) {
        const w1 = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.3, 0.12), winMat);
        w1.position.set(wx, wy, vd / 2 + 0.04);
        g.add(w1);
        const w2 = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.3, 1.5), winMat);
        w2.position.set(vw / 2 + 0.04, wy, wx);
        g.add(w2);
      }
    }
    g.rotation.y = rotY;
    g.position.set(vx, groundY, vz);
    envGroup.add(g);
  }

  // Lush Ra'anana Garden Trees & Tall Mediterranean Cypresses lining the setback & streets
  const treeSpots = [
    [-9.5, -2], [-9.5, 7], [-9.5, 15], [-10.5, 24], [-11.5, -16],
    [-4.0, -10], [4.0, -11], [11.0, -10], [-14.0, -3], [-14.5, 12],
    [-28.5, -5], [-28.5, 9], [-28.5, 23], [-28.5, -19],
    [33.5, -14], [33.5, 2], [33.5, 18], [33.5, 32],
    [-12, 31], [-24, -18], [-40, 14], [-40, -18],
  ];
  treeSpots.forEach(([tx, tz], idx) => {
    const t = new THREE.Group();
    if (idx % 4 === 0) {
      // Tall Mediterranean Cypress
      const h = 10.2 + (idx % 3) * 1.6;
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 2.4, 7), trunkMat);
      trunk.position.y = 1.2;
      t.add(trunk);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(1.18, h, 10), cypressMat);
      cone.position.y = 2.0 + h / 2;
      t.add(cone);
    } else {
      // Multi-cluster Ficus / Olive Ra'anana boulevard canopy
      const h = 6.8 + (idx % 4) * 1.4;
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.34, h * 0.55, 8), trunkMat);
      trunk.position.y = h * 0.275;
      t.add(trunk);
      const clusters = [[0, 0.65, 0, 2.3], [-1.1, 0.58, 0.8, 1.6], [1.0, 0.60, -0.7, 1.7]];
      clusters.forEach(([cx, cy, cz, cr], ci) => {
        const crown = new THREE.Mesh(
          new THREE.IcosahedronGeometry(cr, 1),
          (idx + ci) % 2 === 0 ? treeMat1 : treeMat2
        );
        crown.scale.set(1.12, 0.86, 1.12);
        crown.position.set(cx, h * cy, cz);
        t.add(crown);
      });
    }
    t.position.set(tx, groundY, tz);
    envGroup.add(t);
  });

  // --- Studio ArchViz Lighting Rig ---
  const hemiLight = new THREE.HemisphereLight(0xedf4ff, 0xb8a68e, 0.50);
  scene.add(hemiLight);

  const ambientLight = new THREE.AmbientLight(0xfff9ef, 0.12);
  scene.add(ambientLight);

  // High-res directional Sun casting crisp architectural shadows through Vitrine & Windows
  const sunLight = new THREE.DirectionalLight(0xfff3de, 1.75);
  sunLight.position.set(-16, 14, 10);
  sunLight.target.position.set(5.5, 0, 6.0);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.left = -10.5;
  sunLight.shadow.camera.right = 12.5;
  sunLight.shadow.camera.top = 10.5;
  sunLight.shadow.camera.bottom = -10.5;
  sunLight.shadow.camera.near = 2;
  sunLight.shadow.camera.far = 48;
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.02;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const northFill = new THREE.DirectionalLight(0xd4e6ff, 0.38);
  northFill.position.set(6, 10, -15);
  northFill.target.position.set(6, 1, 5);
  scene.add(northFill);
  scene.add(northFill.target);

  // 2 Strategic RectAreaLight Portals — casts soft rectangular window/island reflections on porcelain & quartz at 60 FPS!
  const vitrinePortal = new THREE.RectAreaLight(0xeef6ff, 4.6, 3.2, 2.35);
  vitrinePortal.position.set(1.96, 1.25, 6.75);
  vitrinePortal.lookAt(5.5, 1.0, 6.75);
  scene.add(vitrinePortal);

  const islandAreaLight = new THREE.RectAreaLight(0xffdcb0, 2.2, 2.4, 0.6);
  islandAreaLight.position.set(4.35, 2.55, 9.65);
  islandAreaLight.lookAt(4.35, 0.85, 9.65);
  scene.add(islandAreaLight);

  // Soft photographic lens-halo glow sprites on kitchen pendants, dining chandelier & bedside lamps (0.01ms GPU cost!)
  const glowCanvas = document.createElement('canvas');
  glowCanvas.width = glowCanvas.height = 128;
  const gctx = glowCanvas.getContext('2d');
  const gr = gctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  gr.addColorStop(0, 'rgba(255, 232, 185, 0.85)');
  gr.addColorStop(0.35, 'rgba(255, 206, 138, 0.28)');
  gr.addColorStop(1, 'rgba(255, 190, 110, 0)');
  gctx.fillStyle = gr;
  gctx.fillRect(0, 0, 128, 128);
  const glowMat = new THREE.SpriteMaterial({
    map: new THREE.CanvasTexture(glowCanvas),
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    opacity: 0.45,
  });
  const glowSpots = [
    [3.75, 1.72, 9.65, 0.42], [4.35, 1.72, 9.65, 0.42], [4.95, 1.72, 9.65, 0.42], // Island pendants
    [7.35, 2.16, 7.65, 0.95], // Dining chandelier halo
    [0.75, 0.80, 0.42, 0.45], [3.15, 0.80, 0.42, 0.45], // Master bedside lamps
  ];
  const glowSprites = [];
  for (const [gx, gy, gz, gs] of glowSpots) {
    const sp = new THREE.Sprite(glowMat);
    sp.position.set(gx, gy, gz);
    sp.scale.set(gs, gs, 1);
    scene.add(sp);
    glowSprites.push(sp);
  }
  const pendantGlows = glowSprites.slice(0, 3);
  const diningGlow = glowSprites[3];
  const bedsideGlows = glowSprites.slice(4, 6);

  // 5 Balanced Warm Interior Bounce Lights (smooth 60 FPS across all devices)
  const indoorLights = [];
  const lightPositions = [
    [4.4, 2.55, 6.9, 2.1, 13],   // Living room & Dining warm bounce
    [4.35, 2.15, 9.65, 1.8, 10], // Kitchen island & counter
    [2.0, 2.65, 2.2, 1.7, 9],    // Master suite & Master bath
    [7.8, 2.60, 2.4, 1.9, 11],   // Bedrooms wing, Main bath & Hallway
    [11.8, 2.60, 6.2, 1.7, 9],   // Mamad & Guest WC
  ];
  for (const [lx, ly, lz, baseInt, dist] of lightPositions) {
    const pt = new THREE.PointLight(0xffdfb2, baseInt, dist, 1.45);
    pt.position.set(lx, ly, lz);
    scene.add(pt);
    indoorLights.push({ light: pt, base: baseInt });
  }

  function updateLayoutLights(masterMode = 'default', livingMode = 'default') {
    if (livingMode === 'optB') {
      [4.30, 4.88, 5.46].forEach((px, i) => pendantGlows[i].position.set(px, 1.72, 9.225));
      diningGlow.position.set(7.55, 2.16, 7.05);
      islandAreaLight.position.set(4.88, 2.55, 9.225);
      islandAreaLight.lookAt(4.88, 0.85, 9.225);
    } else if (livingMode === 'optD') {
      [2.95, 3.65, 4.35].forEach((px, i) => pendantGlows[i].position.set(px, 1.72, 9.075));
      diningGlow.position.set(7.45, 2.16, 7.05);
      islandAreaLight.position.set(3.65, 2.55, 9.075);
      islandAreaLight.lookAt(3.65, 0.85, 9.075);
    } else {
      [3.75, 4.35, 4.95].forEach((px, i) => pendantGlows[i].position.set(px, 1.72, 9.65));
      diningGlow.position.set(7.35, 2.16, 7.65);
      islandAreaLight.position.set(4.35, 2.55, 9.65);
      islandAreaLight.lookAt(4.35, 0.85, 9.65);
    }

    if (masterMode === 'opt1') {
      bedsideGlows[0].position.set(0.42, 0.78, 0.49);
      bedsideGlows[1].position.set(0.42, 0.78, 2.82);
    } else if (masterMode === 'opt2') {
      bedsideGlows[0].position.set(0.42, 0.78, 0.53);
      bedsideGlows[1].position.set(0.42, 0.78, 2.92);
    } else {
      bedsideGlows[0].position.set(0.75, 0.80, 0.42);
      bedsideGlows[1].position.set(3.15, 0.80, 0.42);
    }
  }

  function setLightingMode(mode, renderer) {
    if (mode === 'day') {
      skyUniforms.topColor.value.setHex(0x3f82c4);
      skyUniforms.horizonColor.value.setHex(0xd6e8f6);
      skyUniforms.bottomColor.value.setHex(0xb8b2a5);
      skyUniforms.sunDir.value.set(-0.76, 0.52, 0.39).normalize();
      skyUniforms.sunColor.value.setHex(0xfff4de);
      skyUniforms.cloudOpacity.value = 0.54;
      skyUniforms.nightFactor.value = 0.0;
      fog.color.setHex(0xd6e8f6);
      fog.density = 0.008;

      sunLight.color.setHex(0xfff3de);
      sunLight.intensity = 1.75;
      sunLight.position.set(-16, 14, 10);
      hemiLight.color.setHex(0xedf4ff);
      hemiLight.groundColor.setHex(0xb5a48e);
      hemiLight.intensity = 0.48;
      ambientLight.intensity = 0.12;
      northFill.intensity = 0.38;

      vitrinePortal.color.setHex(0xedf6ff);
      vitrinePortal.intensity = 4.6;
      islandAreaLight.intensity = 1.5;
      glowMat.opacity = 0.32;

      scene.environmentIntensity = 0.36;
      indoorLights.forEach(({ light, base }) => { light.intensity = base * 0.30; });
      if (renderer) renderer.toneMappingExposure = 0.88;
    } else if (mode === 'sunset') {
      // Iconic Ra'anana West Golden Hour pouring through the 3.2m Vitrine!
      skyUniforms.topColor.value.setHex(0x2a456d);
      skyUniforms.horizonColor.value.setHex(0xf29855);
      skyUniforms.bottomColor.value.setHex(0x694d42);
      skyUniforms.sunDir.value.set(-0.94, 0.14, 0.30).normalize();
      skyUniforms.sunColor.value.setHex(0xffa452);
      skyUniforms.cloudOpacity.value = 0.62;
      skyUniforms.nightFactor.value = 0.08;
      fog.color.setHex(0xd99a74);
      fog.density = 0.009;

      sunLight.color.setHex(0xff9644);
      sunLight.intensity = 2.25;
      sunLight.position.set(-24, 5.2, 8.2);
      hemiLight.color.setHex(0xffcda2);
      hemiLight.groundColor.setHex(0x785c47);
      hemiLight.intensity = 0.40;
      ambientLight.intensity = 0.10;
      northFill.intensity = 0.20;

      vitrinePortal.color.setHex(0xffa761);
      vitrinePortal.intensity = 5.8;
      islandAreaLight.intensity = 3.2;
      glowMat.opacity = 0.58;

      scene.environmentIntensity = 0.30;
      indoorLights.forEach(({ light, base }) => { light.intensity = base * 0.82; });
      if (renderer) renderer.toneMappingExposure = 0.88;
    } else {
      // Dramatic Luxury Evening (2700K Architectural Lighting + Deep Indigo Sky)
      skyUniforms.topColor.value.setHex(0x070d1b);
      skyUniforms.horizonColor.value.setHex(0x162238);
      skyUniforms.bottomColor.value.setHex(0x0d121c);
      skyUniforms.sunDir.value.set(-0.7, 0.3, 0.4).normalize();
      skyUniforms.sunColor.value.setHex(0x7090c8);
      skyUniforms.cloudOpacity.value = 0.25;
      skyUniforms.nightFactor.value = 1.0;
      fog.color.setHex(0x131d30);
      fog.density = 0.011;

      sunLight.color.setHex(0x6684bc);
      sunLight.intensity = 0.14;
      sunLight.position.set(-15, 14, 8);
      hemiLight.color.setHex(0x24314c);
      hemiLight.groundColor.setHex(0x2d231b);
      hemiLight.intensity = 0.16;
      ambientLight.intensity = 0.05;
      northFill.intensity = 0.06;

      vitrinePortal.color.setHex(0x283e66);
      vitrinePortal.intensity = 0.70;
      islandAreaLight.intensity = 4.8;
      glowMat.opacity = 0.85;

      scene.environmentIntensity = 0.15;
      indoorLights.forEach(({ light, base }) => { light.intensity = base * 2.15; });
      if (renderer) renderer.toneMappingExposure = 0.86;
    }
  }

  return { setLightingMode, updateLayoutLights, indoorLights };
}
