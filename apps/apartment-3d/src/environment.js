import * as THREE from 'three';

/**
 * Creates the Ra'anana 4th-floor outdoor context (sky dome, villa neighborhood
 * with terracotta red roofs, green public park trees) and dynamic lighting modes
 * (daylight, west golden sunset, evening indoor ambiance).
 */
export function createEnvironment(scene) {
  const envGroup = new THREE.Group();
  envGroup.name = 'raanana_environment';
  scene.add(envGroup);

  // Sky Dome shader for realistic gradient sky
  const skyUniforms = {
    topColor: { value: new THREE.Color(0x5b9bd5) },
    horizonColor: { value: new THREE.Color(0xdbeaf4) },
    bottomColor: { value: new THREE.Color(0xc8c3b8) },
  };
  const skyGeo = new THREE.SphereGeometry(140, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyUniforms,
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: `
      varying vec3 vWorldPosition;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPosition = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 horizonColor;
      uniform vec3 bottomColor;
      varying vec3 vWorldPosition;
      void main() {
        float h = normalize(vWorldPosition).y;
        vec3 col = h >= 0.0
          ? mix(horizonColor, topColor, pow(h, 0.55))
          : mix(horizonColor, bottomColor, pow(-h, 0.5));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.position.set(6, 0, 6);
  envGroup.add(skyMesh);

  // Ground plane 12 meters below (Floor 4 elevation!)
  const groundY = -12.0;
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(240, 240),
    new THREE.MeshStandardMaterial({ color: 0x7d8f69, roughness: 0.95 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(6, groundY, 6);
  envGroup.add(ground);

  // Neighboring Ra'anana villas with red terracotta roofs & green park trees
  // Positioned West (X < -10) and North (Z < -8) so views out the Balcony & Bedrooms feel authentic!
  const villaWallMat = new THREE.MeshStandardMaterial({ color: 0xece5d8, roughness: 0.88 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xa64b35, roughness: 0.78 });
  const treeMat1 = new THREE.MeshStandardMaterial({ color: 0x4c6e44, roughness: 0.85 });
  const treeMat2 = new THREE.MeshStandardMaterial({ color: 0x628552, roughness: 0.85 });
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c4636, roughness: 0.9 });

  const villaSpots = [
    [-22, -4, 9, 6.2, 8],
    [-26, 12, 10, 6.5, 9],
    [-38, 4, 11, 6.0, 10],
    [-36, 22, 9, 6.8, 8],
    [-18, -18, 9, 6.0, 8],
    [-2, -22, 10, 6.4, 9],
    [14, -24, 9, 6.2, 8],
    [28, -18, 10, 6.5, 9],
    [-46, -14, 12, 6.4, 10],
    [8, -38, 11, 6.5, 9],
    [-28, -32, 10, 6.2, 9],
  ];

  for (const [vx, vz, vw, vh, vd] of villaSpots) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(vw, vh, vd), villaWallMat);
    body.position.y = vh / 2;
    g.add(body);
    const roof = new THREE.Mesh(new THREE.ConeGeometry(Math.max(vw, vd) * 0.76, 2.6, 4), roofMat);
    roof.rotation.y = Math.PI / 4;
    roof.position.y = vh + 1.3;
    g.add(roof);
    g.position.set(vx, groundY, vz);
    envGroup.add(g);
  }

  // Park trees along the adjacent green park (West & North)
  const treeSpots = [
    [-10, 2], [-12, 10], [-9, 17], [-15, 7], [-16, 16], [-14, -6],
    [-7, -10], [2, -11], [10, -10], [18, -12], [-20, 4], [-30, 16],
    [-22, 20], [-8, -16], [5, -16], [22, -7], [-12, 23], [-24, -12],
  ];
  treeSpots.forEach(([tx, tz], idx) => {
    const t = new THREE.Group();
    const h = 6.5 + (idx % 4) * 1.4;
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.36, h * 0.55, 7), trunkMat);
    trunk.position.y = h * 0.275;
    t.add(trunk);
    const crown = new THREE.Mesh(
      new THREE.DodecahedronGeometry(2.2 + (idx % 3) * 0.55, 1),
      idx % 2 === 0 ? treeMat1 : treeMat2
    );
    crown.scale.set(1.1, 0.9, 1.1);
    crown.position.y = h * 0.65;
    t.add(crown);
    t.position.set(tx, groundY, tz);
    envGroup.add(t);
  });

  // --- Lighting Rig ---
  const hemiLight = new THREE.HemisphereLight(0xf6f9ff, 0xcabca8, 0.85);
  scene.add(hemiLight);

  const ambientLight = new THREE.AmbientLight(0xfffaf2, 0.28);
  scene.add(ambientLight);

  const sunLight = new THREE.DirectionalLight(0xfff5e4, 2.2);
  sunLight.position.set(-18, 16, 10);
  sunLight.target.position.set(5.5, 0, 6.0);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.left = -12;
  sunLight.shadow.camera.right = 14;
  sunLight.shadow.camera.top = 12;
  sunLight.shadow.camera.bottom = -12;
  sunLight.shadow.camera.near = 2;
  sunLight.shadow.camera.far = 52;
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.025;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Soft North sky fill light through bedroom windows
  const northFill = new THREE.DirectionalLight(0xd9e9ff, 0.55);
  northFill.position.set(6, 10, -15);
  northFill.target.position.set(6, 1, 5);
  scene.add(northFill);
  scene.add(northFill.target);

  // Interior architectural warm bounce lights (5 balanced lights for smooth 60 FPS everywhere)
  const indoorLights = [];
  const lightPositions = [
    [4.4, 2.55, 6.9, 2.2, 13],  // Living room & Dining warm glow
    [4.35, 2.15, 9.65, 2.0, 10], // Kitchen island pendants & counter
    [2.0, 2.65, 2.2, 1.8, 9],    // Master suite & Master bath
    [7.8, 2.60, 2.4, 2.0, 11],   // Bedrooms wing, Main bath & Hallway
    [11.8, 2.60, 6.2, 1.8, 9],   // Mamad & Guest WC
  ];
  for (const [lx, ly, lz, baseInt, dist] of lightPositions) {
    const pt = new THREE.PointLight(0xffdfb5, baseInt, dist, 1.45);
    pt.position.set(lx, ly, lz);
    scene.add(pt);
    indoorLights.push({ light: pt, base: baseInt });
  }

  function setLightingMode(mode, renderer) {
    if (mode === 'day') {
      skyUniforms.topColor.value.setHex(0x4a89c7);
      skyUniforms.horizonColor.value.setHex(0xd6e7f4);
      skyUniforms.bottomColor.value.setHex(0xbcb5a8);
      sunLight.color.setHex(0xfff4e0);
      sunLight.intensity = 1.65;
      sunLight.position.set(-16, 15, 11);
      hemiLight.color.setHex(0xeef4ff);
      hemiLight.groundColor.setHex(0xb5a48e);
      hemiLight.intensity = 0.52;
      ambientLight.intensity = 0.14;
      northFill.intensity = 0.42;
      scene.environmentIntensity = 0.38;
      indoorLights.forEach(({ light, base }) => { light.intensity = base * 0.35; });
      if (renderer) renderer.toneMappingExposure = 0.86;
    } else if (mode === 'sunset') {
      // Iconic Ra'anana West Golden Hour streaming across the 20sqm balcony & living room!
      skyUniforms.topColor.value.setHex(0x324d76);
      skyUniforms.horizonColor.value.setHex(0xf09c5e);
      skyUniforms.bottomColor.value.setHex(0x6e5144);
      sunLight.color.setHex(0xff9b4a);
      sunLight.intensity = 2.15;
      sunLight.position.set(-24, 5.8, 8.5);
      hemiLight.color.setHex(0xffcfa6);
      hemiLight.groundColor.setHex(0x7d614c);
      hemiLight.intensity = 0.44;
      ambientLight.intensity = 0.11;
      northFill.intensity = 0.22;
      scene.environmentIntensity = 0.32;
      indoorLights.forEach(({ light, base }) => { light.intensity = base * 0.85; });
      if (renderer) renderer.toneMappingExposure = 0.86;
    } else {
      // Cozy luxury evening lighting (2700K architectural lighting with rich twilight contrast)
      skyUniforms.topColor.value.setHex(0x091020);
      skyUniforms.horizonColor.value.setHex(0x19263e);
      skyUniforms.bottomColor.value.setHex(0x0f141e);
      sunLight.color.setHex(0x6684bc);
      sunLight.intensity = 0.18;
      sunLight.position.set(-15, 14, 8);
      hemiLight.color.setHex(0x283654);
      hemiLight.groundColor.setHex(0x2f251d);
      hemiLight.intensity = 0.18;
      ambientLight.intensity = 0.06;
      northFill.intensity = 0.08;
      scene.environmentIntensity = 0.16;
      indoorLights.forEach(({ light, base }) => { light.intensity = base * 2.1; });
      if (renderer) renderer.toneMappingExposure = 0.84;
    }
  }

  return { setLightingMode, indoorLights };
}
