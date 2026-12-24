# Apartment 3D — Erez-Tirosh Apt 17 (Ra'anana)

Interactive 3D furnished apartment walkthrough and dimensioned architectural CAD viewer for Apartment 17, Erez-Tirosh (David Elazar 5, Ra'anana — Floor 4, 5 rooms, 132 m² + 20 m² sun balcony).

## Features
- **First-Person 3D Walkthrough (`סיור רגלי 3D`):** `WASD`/Arrows, 360° mouse/touch look, click-to-glide navigation, wall collision sliding, and interactive hinged doors.
- **3D Dollhouse Cutaway (`מבט בובות 3D`):** Orbit and zoom around the furnished floor plan above Ra'anana's villa neighborhood; click any room to enter First-Person mode.
- **Dynamic Lighting:** Daylight, West Golden Hour sunset, and warm 2700K evening ambiance.
- **3D Measuring Tool & Live Mini-Map:** Click any two points in 3D to measure distances in centimeters.
- **Dimensioned CAD Blueprint (`שרטוט CAD מידות`):** Zoom/pan architectural SVG drawing with direct downloads for AutoCAD DXF (`/downloads/erez_tirosh_apt17_plan.dxf`), SVG, and PNG.

## Local Development
```bash
npm ci
npm run dev
```

## Production
Stateless static bundle served by `nginx:1.27-alpine` on container port `3000` (mapped to `127.0.0.1:8090` in `infra/apps/apartment-3d.yaml`). No environment variables or volumes required.
