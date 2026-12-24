#!/usr/bin/env python3
"""
Generate accurate AutoCAD DXF (R2010) and high-resolution dimensioned
architectural SVG blueprint for Apartment 17, Erez-Tirosh, David Elazar 5, Ra'anana.
All coordinates are in centimeters (cm) from data/apartment_plan.json.
"""

import json
import math
import os
from pathlib import Path
import ezdxf
from ezdxf import colors
from ezdxf.enums import TextEntityAlignment

ROOT = Path(__file__).resolve().parent.parent
PLAN_PATH = ROOT / "data" / "apartment_plan.json"
OUT_DXF = ROOT / "cad" / "erez_tirosh_apt17_plan.dxf"
OUT_SVG = ROOT / "cad" / "erez_tirosh_apt17_blueprint.svg"

with open(PLAN_PATH, "r", encoding="utf-8") as f:
    PLAN = json.load(f)

# In SVG/plan JSON, Y grows downward (North=0, South=1179).
# In AutoCAD DXF, Y grows upward (South=0, North=1179).
MAX_Y = 1179.0

def dxf_pt(x, y):
    return (float(x), float(MAX_Y - y))


def build_dxf():
    doc = ezdxf.new("R2010", setup=True)
    doc.units = ezdxf.units.CM
    msp = doc.modelspace()

    # Configure architectural dimension style
    dimstyle = doc.dimstyles.new("ARCH_CM")
    dimstyle.dxf.dimtxt = 14.0      # text height in cm
    dimstyle.dxf.dimasz = 10.0      # arrow/tick size
    dimstyle.dxf.dimtsz = 8.0       # architectural oblique tick
    dimstyle.dxf.dimexe = 10.0      # extension line beyond dim line
    dimstyle.dxf.dimexo = 8.0       # extension line offset
    dimstyle.dxf.dimgap = 6.0       # gap from dim line to text
    dimstyle.dxf.dimdec = 0         # integer cm
    dimstyle.dxf.dimclrd = 1        # red dim lines
    dimstyle.dxf.dimclre = 8        # gray extension lines
    dimstyle.dxf.dimclrt = 7        # white/black text
    dimstyle.dxf.dimtad = 1         # text above dim line

    # Layers
    layers = [
        ("A-WALL-EXT", 7, 50),
        ("A-WALL-MAMAD", 1, 60),
        ("A-WALL-INT", 8, 30),
        ("A-WALL-HATCH", 9, 13),
        ("A-DOOR", 30, 20),
        ("A-WIND", 4, 25),
        ("A-BALC", 3, 25),
        ("A-CLOSET", 8, 18),
        ("A-FIXT", 5, 18),
        ("A-FURN", 9, 13),
        ("A-DIM-EXT", 1, 18),
        ("A-DIM-INT", 2, 15),
        ("A-ANNO-ROOM", 7, 20),
        ("A-TITLE", 7, 35),
    ]
    for name, color, lw in layers:
        if name not in doc.layers:
            doc.layers.add(name, color=color, lineweight=lw)

    def add_rect(x1, y1, x2, y2, layer, hatch_pattern=None, hatch_scale=15.0, hatch_angle=45.0):
        pts = [dxf_pt(x1, y1), dxf_pt(x2, y1), dxf_pt(x2, y2), dxf_pt(x1, y2)]
        msp.add_lwpolyline(pts, close=True, dxfattribs={"layer": layer})
        if hatch_pattern:
            h = msp.add_hatch(dxfattribs={"layer": "A-WALL-HATCH"})
            if hatch_pattern == "SOLID":
                h.set_solid_fill(color=253)
            else:
                h.set_pattern_fill(hatch_pattern, scale=hatch_scale, angle=hatch_angle)
            h.paths.add_polyline_path(pts, is_closed=True)

    # 1. Balcony slab & deck lines
    b = PLAN["balcony_railing"]
    add_rect(b["x"], b["y"], b["x"] + b["w"], b["y"] + b["h"], "A-BALC")
    for dx in range(int(b["x"]) + 20, int(b["x"] + b["w"]), 20):
        msp.add_line(dxf_pt(dx, b["y"] + 8), dxf_pt(dx, b["y"] + b["h"] - 8), dxfattribs={"layer": "A-FURN"})

    # 2. Walls with architectural hatching
    for w in PLAN["walls"]:
        if w["type"] == "mamad":
            add_rect(w["x1"], w["y1"], w["x2"], w["y2"], "A-WALL-MAMAD", "ANSI37", 12.0, 0.0)
        elif w["type"] == "exterior":
            add_rect(w["x1"], w["y1"], w["x2"], w["y2"], "A-WALL-EXT", "ANSI31", 14.0, 45.0)
        else:
            add_rect(w["x1"], w["y1"], w["x2"], w["y2"], "A-WALL-INT", "SOLID")

    # 3. Windows & Vitrines
    for win in PLAN["windows"]:
        x1, y1, x2, y2 = win["x1"], win["y1"], win["x2"], win["y2"]
        add_rect(x1, y1, x2, y2, "A-WIND")
        if (x2 - x1) >= (y2 - y1):
            ym = (y1 + y2) / 2.0
            msp.add_line(dxf_pt(x1, ym - 3), dxf_pt(x2, ym - 3), dxfattribs={"layer": "A-WIND"})
            msp.add_line(dxf_pt(x1, ym + 3), dxf_pt(x2, ym + 3), dxfattribs={"layer": "A-WIND"})
        else:
            xm = (x1 + x2) / 2.0
            msp.add_line(dxf_pt(xm - 3, y1), dxf_pt(xm - 3, y2), dxfattribs={"layer": "A-WIND"})
            msp.add_line(dxf_pt(xm + 3, y1), dxf_pt(xm + 3, y2), dxfattribs={"layer": "A-WIND"})

    # 4. Doors with leaves and 90° swing arcs
    for d in PLAN["doors"]:
        hx, hy = d["hinge"]
        lx, ly = d["latch"]
        r = math.hypot(lx - hx, ly - hy)
        a_closed = math.degrees(math.atan2(-(ly - hy), lx - hx))
        # Determine open angle based on swing code
        swing_offsets = {
            "in_sw": -90,
            "in_nw": 90,
            "in_ne": -90,
            "in_se": 90,
        }
        # Compute exact open leaf endpoint
        # Explicit open vector per door for 100% visual accuracy matching floor plan
        open_vectors = {
            "door_entrance": (-r, 0),
            "door_master_suite": (-r, 0),
            "door_master_bath": (-r, 0),
            "door_mid_bed": (0, -r),
            "door_main_bath": (0, -r),
            "door_east_bed": (0, -r),
            "door_mamad": (r, 0),
            "door_guest_wc": (r, 0),
        }
        ox, oy = open_vectors[d["id"]]
        ex, ey = hx + ox, hy + oy
        msp.add_line(dxf_pt(hx, hy), dxf_pt(ex, ey), dxfattribs={"layer": "A-DOOR"})
        a1 = math.degrees(math.atan2((MAX_Y - ly) - (MAX_Y - hy), lx - hx)) % 360
        a2 = math.degrees(math.atan2((MAX_Y - ey) - (MAX_Y - hy), ex - hx)) % 360
        diff = (a2 - a1) % 360
        start_a, end_a = (a1, a2) if diff <= 180 else (a2, a1)
        msp.add_arc(dxf_pt(hx, hy), radius=r, start_angle=start_a, end_angle=end_a, dxfattribs={"layer": "A-DOOR"})

    # 5. Built-in closets
    for cl in PLAN["built_in_closets"]:
        x, y, w, h = cl["x"], cl["y"], cl["w"], cl["h"]
        add_rect(x, y, x + w, y + h, "A-CLOSET")
        if w > h:
            msp.add_line(dxf_pt(x + 6, y + h / 2), dxf_pt(x + w - 6, y + h / 2), dxfattribs={"layer": "A-CLOSET"})
        else:
            msp.add_line(dxf_pt(x + w / 2, y + 6), dxf_pt(x + w / 2, y + h - 6), dxfattribs={"layer": "A-CLOSET"})

    # 6. Key fixtures & furniture outlines in CAD
    # Kitchen counter along South wall (495 cm total from X=192 to 687)
    add_rect(192, 1092, 687, 1157, "A-FIXT")
    # Tall cabinets X marks (192..312)
    msp.add_line(dxf_pt(192, 1092), dxf_pt(252, 1157), dxfattribs={"layer": "A-FIXT"})
    msp.add_line(dxf_pt(252, 1092), dxf_pt(192, 1157), dxfattribs={"layer": "A-FIXT"})
    msp.add_line(dxf_pt(252, 1092), dxf_pt(312, 1157), dxfattribs={"layer": "A-FIXT"})
    msp.add_line(dxf_pt(312, 1092), dxf_pt(252, 1157), dxfattribs={"layer": "A-FIXT"})
    # Sink (445..525)
    add_rect(445, 1102, 525, 1147, "A-FIXT")
    # Fridge (597..687)
    add_rect(597, 1085, 687, 1157, "A-FIXT")
    # Kitchen Island (305..565, Y=915..1015)
    add_rect(305, 915, 565, 1015, "A-FIXT")
    # Cooktop on island
    add_rect(435, 932, 515, 1000, "A-FIXT")
    # Living room sofa, rug, armchairs, dining table
    add_rect(265, 525, 535, 785, "A-FURN")  # Rug
    add_rect(295, 725, 505, 815, "A-FURN")  # 3-seat sofa
    add_rect(325, 610, 465, 680, "A-FURN")  # Coffee table
    add_rect(510, 545, 585, 625, "A-FURN")  # Armchair 1
    add_rect(510, 645, 585, 725, "A-FURN")  # Armchair 2
    msp.add_circle(dxf_pt(735, 765), radius=65, dxfattribs={"layer": "A-FURN"})  # Round dining table
    # Beds
    add_rect(105, 28, 285, 228, "A-FURN")   # Master bed (180x200)
    add_rect(424, 28, 524, 228, "A-FURN")   # Mid bed (100x200)
    add_rect(1099, 28, 1199, 228, "A-FURN") # East bed (100x200)
    add_rect(1255, 630, 1355, 830, "A-FURN")# Mamad bed (100x200)
    # Bathrooms fixtures
    add_rect(22, 319, 112, 467, "A-FIXT")   # Master walk-in shower
    add_rect(195, 415, 274, 467, "A-FIXT")  # Master vanity
    add_rect(852, 202, 922, 368, "A-FIXT")  # Main bathtub
    add_rect(704, 232, 756, 368, "A-FIXT")  # Main vanity

    # 7. Exterior & Interior AutoCAD Linear Dimensions
    def add_h_dim(x1, x2, y_ref, offset_cm, layer="A-DIM-EXT"):
        p1 = dxf_pt(x1, y_ref)
        p2 = dxf_pt(x2, y_ref)
        # In DXF coords, positive distance moves UP (North) if base is above
        dim = msp.add_linear_dim(
            base=(p1[0], p1[1] + offset_cm),
            p1=p1, p2=p2, angle=0, dimstyle="ARCH_CM",
            dxfattribs={"layer": layer}
        )
        dim.render()

    def add_v_dim(y1, y2, x_ref, offset_cm, layer="A-DIM-EXT"):
        p1 = dxf_pt(x_ref, y1)
        p2 = dxf_pt(x_ref, y2)
        dim = msp.add_linear_dim(
            base=(p1[0] + offset_cm, p1[1]),
            p1=p1, p2=p2, angle=90, dimstyle="ARCH_CM",
            dxfattribs={"layer": layer}
        )
        dim.render()

    # Exterior North chain (overall + room spans)
    add_h_dim(0, 1226, 0, 110, "A-DIM-EXT")
    add_h_dim(0, 414, 0, 55, "A-DIM-EXT")
    add_h_dim(414, 699, 0, 55, "A-DIM-EXT")
    add_h_dim(699, 929, 0, 55, "A-DIM-EXT")
    add_h_dim(929, 1226, 0, 55, "A-DIM-EXT")

    # Exterior South chain (balcony + kitchen + entry)
    add_h_dim(-125, 897, 1179, -110, "A-DIM-EXT")
    add_h_dim(-125, 170, 1179, -55, "A-DIM-EXT")
    add_h_dim(170, 897, 1179, -55, "A-DIM-EXT")

    # Exterior West chain
    add_v_dim(0, 1179, -125, -100, "A-DIM-EXT")
    add_v_dim(0, 489, 0, -55, "A-DIM-EXT")
    add_v_dim(489, 1179, -125, -50, "A-DIM-EXT")

    # Exterior East chain
    add_v_dim(0, 860, 1386, 100, "A-DIM-EXT")
    add_v_dim(0, 414, 1226, 55, "A-DIM-EXT")
    add_v_dim(414, 860, 1386, 50, "A-DIM-EXT")
    add_v_dim(860, 1179, 897, 55, "A-DIM-EXT")

    # Interior Room Dimensions (exact plan numbers!)
    add_h_dim(22, 409, 270, 0, "A-DIM-INT")      # Master Bed 387
    add_v_dim(22, 309, 65, 0, "A-DIM-INT")       # Master Bed 287
    add_h_dim(22, 274, 345, 0, "A-DIM-INT")      # Master Bath 252
    add_v_dim(319, 467, 150, 0, "A-DIM-INT")     # Master Bath 148
    add_h_dim(419, 694, 270, 0, "A-DIM-INT")     # Mid Bed 275
    add_v_dim(22, 372, 650, 0, "A-DIM-INT")      # Mid Bed 350
    add_h_dim(704, 924, 300, 0, "A-DIM-INT")     # Main Bath 220
    add_v_dim(137, 372, 790, 0, "A-DIM-INT")     # Main Bath 235
    add_h_dim(934, 1204, 270, 0, "A-DIM-INT")    # East Bed 270
    add_v_dim(22, 371, 980, 0, "A-DIM-INT")      # East Bed 349
    add_h_dim(1064, 1361, 520, 0, "A-DIM-INT")   # Mamad 297
    add_v_dim(439, 835, 1170, 0, "A-DIM-INT")    # Mamad 396
    add_h_dim(934, 1039, 680, 0, "A-DIM-INT")    # Guest WC 105
    add_v_dim(555, 775, 985, 0, "A-DIM-INT")     # Guest WC 220
    add_h_dim(192, 924, 510, 0, "A-DIM-INT")     # Living+Dining 732
    add_v_dim(477, 1157, 235, 0, "A-DIM-INT")    # Living+Kitchen 680
    add_h_dim(192, 687, 1065, 0, "A-DIM-INT")    # Kitchen 495

    # 8. Room Labels (English + Dimensions for broad CAD viewer font compatibility)
    for r in PLAN["rooms"]:
        lx, ly = r["label_pos"]
        msp.add_text(
            r["name_en"].upper(),
            height=15,
            dxfattribs={"layer": "A-ANNO-ROOM"}
        ).set_placement(dxf_pt(lx, ly), align=TextEntityAlignment.MIDDLE_CENTER)
        msp.add_text(
            f'{r["dim_label"]} cm',
            height=11,
            dxfattribs={"layer": "A-ANNO-ROOM"}
        ).set_placement(dxf_pt(lx, ly + 22), align=TextEntityAlignment.MIDDLE_CENTER)

    # 9. Title Block
    tb_x1, tb_y1, tb_x2, tb_y2 = 960, 960, 1460, 1220
    add_rect(tb_x1, tb_y1, tb_x2, tb_y2, "A-TITLE")
    title_lines = [
        ("EREZ-TIROSH | DAVID ELAZAR 5, RA'ANANA", 18, 995),
        ("APARTMENT 17 | FLOOR 4 | 5 ROOMS", 14, 1035),
        ("APARTMENT AREA: 132 SQM  |  BALCONY: 20 SQM", 12, 1070),
        ("ORIENTATION: NORTH, WEST  |  CEILING H: 300 CM", 12, 1102),
        ("SCALE 1:50  |  UNITS: CENTIMETERS (CM)", 12, 1134),
        ("ARCHITECTURAL DIMENSIONED PLAN (CAD DXF)", 11, 1170),
    ]
    for txt, ht, yy in title_lines:
        msp.add_text(txt, height=ht, dxfattribs={"layer": "A-TITLE"}).set_placement(
            dxf_pt((tb_x1 + tb_x2) / 2, yy), align=TextEntityAlignment.MIDDLE_CENTER
        )

    doc.saveas(OUT_DXF)
    print(f"Saved AutoCAD DXF: {OUT_DXF} ({OUT_DXF.stat().st_size:,} bytes)")


def build_svg():
    """Build publication-grade dimensioned architectural blueprint SVG (with Hebrew + CAD chains)."""
    # Canvas margins around apartment bounds (-125..1386, 0..1179)
    # Extra space on left/top/bottom for exterior dim chains and right/bottom for title block & spec
    vx, vy, vw, vh = -330, -210, 1980, 1650

    parts = []
    parts.append(f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vx} {vy} {vw} {vh}" width="2400" height="2000" font-family="DejaVu Sans, Arial, Helvetica, sans-serif">
  <defs>
    <pattern id="grid50" width="50" height="50" patternUnits="userSpaceOnUse">
      <path d="M 50 0 L 0 0 0 50" fill="none" stroke="#e9edf2" stroke-width="0.9"/>
    </pattern>
    <pattern id="grid100" width="100" height="100" patternUnits="userSpaceOnUse">
      <rect width="100" height="100" fill="url(#grid50)"/>
      <path d="M 100 0 L 0 0 0 100" fill="none" stroke="#dce3ec" stroke-width="1.4"/>
    </pattern>
    <pattern id="hatchExt" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="10" height="10" fill="#cbd5e1"/>
      <line x1="0" y1="0" x2="0" y2="10" stroke="#475569" stroke-width="1.6"/>
    </pattern>
    <pattern id="hatchMamad" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="10" height="10" fill="#94a3b8"/>
      <line x1="0" y1="0" x2="0" y2="10" stroke="#1e293b" stroke-width="1.8"/>
      <line x1="0" y1="0" x2="10" y2="0" stroke="#1e293b" stroke-width="1.4"/>
    </pattern>
    <pattern id="deckPattern" width="18" height="18" patternUnits="userSpaceOnUse">
      <rect width="18" height="18" fill="#f7f1e6"/>
      <line x1="0" y1="0" x2="0" y2="18" stroke="#dfd3bf" stroke-width="1.2"/>
    </pattern>
    <pattern id="wetTile" width="30" height="30" patternUnits="userSpaceOnUse">
      <rect width="30" height="30" fill="#eef4f7"/>
      <path d="M 30 0 L 0 0 0 30" fill="none" stroke="#d5e2ea" stroke-width="0.9"/>
    </pattern>
    <pattern id="porcelainTile" width="100" height="100" patternUnits="userSpaceOnUse">
      <rect width="100" height="100" fill="#fcfbf8"/>
      <path d="M 100 0 L 0 0 0 100" fill="none" stroke="#ece8df" stroke-width="0.9"/>
    </pattern>
  </defs>

  <!-- Sheet Background & Architectural Border -->
  <rect x="{vx}" y="{vy}" width="{vw}" height="{vh}" fill="#ffffff"/>
  <rect x="{vx+22}" y="{vy+22}" width="{vw-44}" height="{vh-44}" fill="url(#grid100)" stroke="#1e293b" stroke-width="3"/>
  <rect x="{vx+32}" y="{vy+32}" width="{vw-64}" height="{vh-64}" fill="none" stroke="#1e293b" stroke-width="1.2"/>
''')

    # Room floor fills
    parts.append('  <!-- Room Floors -->')
    for r in PLAN["rooms"]:
        fill = {
            "porcelain": "url(#porcelainTile)",
            "wet_tile": "url(#wetTile)",
            "laundry_tile": "#eef0f2",
            "deck": "url(#deckPattern)",
        }[r["floor_type"]]
        parts.append(f'  <rect x="{r["x"]}" y="{r["y"]}" width="{r["w"]}" height="{r["h"]}" fill="{fill}"/>')
        if "extra_rect" in r:
            er = r["extra_rect"]
            parts.append(f'  <rect x="{er["x"]}" y="{er["y"]}" width="{er["w"]}" height="{er["h"]}" fill="{fill}"/>')

    # Balcony railing outline
    b = PLAN["balcony_railing"]
    parts.append(f'  <rect x="{b["x"]}" y="{b["y"]}" width="{b["w"]}" height="{b["h"]}" fill="none" stroke="#334155" stroke-width="3.5"/>')
    parts.append(f'  <rect x="{b["x"]+5}" y="{b["y"]+5}" width="{b["w"]-5}" height="{b["h"]-10}" fill="none" stroke="#0284c7" stroke-width="1.2" stroke-dasharray="10,4"/>')

    # Furniture & Fixtures (light crisp architectural linework)
    parts.append('  <!-- Furniture & Fixtures -->')
    parts.append('  <g stroke="#64748b" stroke-width="1.4" fill="#f8fafc" fill-opacity="0.85">')
    # Rug & Living Room
    parts.append('    <rect x="265" y="520" width="270" height="270" rx="4" fill="#dcece3" fill-opacity="0.65" stroke="#94b8a4" stroke-dasharray="6,3"/>')
    parts.append('    <rect x="290" y="725" width="215" height="90" rx="6"/>')  # Sofa
    parts.append('    <rect x="298" y="795" width="199" height="16" rx="3" fill="#e2e8f0"/>')
    parts.append('    <rect x="330" y="610" width="135" height="68" rx="4"/>')  # Coffee table
    parts.append('    <rect x="515" y="545" width="76" height="76" rx="5"/>')  # Armchair 1
    parts.append('    <rect x="515" y="645" width="76" height="76" rx="5"/>')  # Armchair 2
    parts.append('    <rect x="295" y="482" width="210" height="24" rx="2" fill="#e2e8f0"/>') # TV console
    # Dining Table + 6 chairs
    parts.append('    <circle cx="735" cy="765" r="65"/>')
    for ang in range(0, 360, 60):
        rad = math.radians(ang)
        cx = 735 + 80 * math.cos(rad)
        cy = 765 + 80 * math.sin(rad)
        parts.append(f'    <circle cx="{cx:.1f}" cy="{cy:.1f}" r="16" fill="#f1f5f9"/>')
    # Kitchen Counter (495 cm) & Island
    parts.append('    <rect x="192" y="1092" width="495" height="65" fill="#f1f5f9"/>')
    parts.append('    <line x1="192" y1="1092" x2="252" y2="1157"/><line x1="252" y1="1092" x2="192" y2="1157"/>')
    parts.append('    <line x1="252" y1="1092" x2="312" y2="1157"/><line x1="312" y1="1092" x2="252" y2="1157"/>')
    parts.append('    <line x1="312" y1="1092" x2="312" y2="1157"/><line x1="597" y1="1092" x2="597" y2="1157"/>')
    parts.append('    <rect x="445" y="1102" width="78" height="45" rx="4" fill="#ffffff"/>')  # Sink
    parts.append('    <circle cx="484" cy="1124" r="5" fill="#cbd5e1"/>')
    parts.append('    <rect x="597" y="1084" width="90" height="73" rx="2" fill="#e2e8f0"/>')  # Fridge
    parts.append('    <rect x="305" y="915" width="260" height="100" fill="#f1f5f9"/>')       # Island
    parts.append('    <rect x="438" y="932" width="76" height="66" rx="3" fill="#e2e8f0"/>')  # Induction
    for bx, by in [(458, 950), (494, 950), (458, 980), (494, 980)]:
        parts.append(f'    <circle cx="{bx}" cy="{by}" r="11" fill="#ffffff"/>')
    for sx in [335, 395, 455, 515]:
        parts.append(f'    <rect x="{sx}" y="886" width="34" height="24" rx="4" fill="#e2e8f0"/>') # 4 Bar stools
    # Balcony Dining & Umbrella & Planters
    parts.append('    <rect x="-15" y="750" width="95" height="190" rx="4"/>')
    for sy in [775, 835, 895]:
        parts.append(f'    <rect x="-42" y="{sy}" width="22" height="36" rx="3"/>')
        parts.append(f'    <rect x="85" y="{sy}" width="22" height="36" rx="3"/>')
    parts.append('    <circle cx="25" cy="985" r="78" fill="#cde5d7" fill-opacity="0.55" stroke="#5f9c7a"/>')
    # Beds
    # Master King Bed
    parts.append('    <rect x="105" y="28" width="180" height="200" rx="5" fill="#d9ebe0"/>')
    parts.append('    <rect x="115" y="36" width="74" height="38" rx="4" fill="#ffffff"/>')
    parts.append('    <rect x="201" y="36" width="74" height="38" rx="4" fill="#ffffff"/>')
    parts.append('    <rect x="52" y="28" width="46" height="42" rx="2"/>')
    parts.append('    <rect x="292" y="28" width="46" height="42" rx="2"/>')
    # Mid Bed + Desk
    parts.append('    <rect x="424" y="28" width="100" height="200" rx="4" fill="#d9ebe0"/>')
    parts.append('    <rect x="434" y="36" width="80" height="34" rx="3" fill="#ffffff"/>')
    parts.append('    <rect x="634" y="28" width="56" height="135" rx="2"/>')
    # East Bed + Desk
    parts.append('    <rect x="1099" y="28" width="100" height="200" rx="4" fill="#d9ebe0"/>')
    parts.append('    <rect x="1109" y="36" width="80" height="34" rx="3" fill="#ffffff"/>')
    parts.append('    <rect x="938" y="28" width="56" height="135" rx="2"/>')
    # Mamad Bed + Desk
    parts.append('    <rect x="1255" y="630" width="100" height="200" rx="4" fill="#d9ebe0"/>')
    parts.append('    <rect x="1265" y="788" width="80" height="34" rx="3" fill="#ffffff"/>')
    parts.append('    <rect x="1215" y="445" width="135" height="56" rx="2"/>')
    # Bathrooms Fixtures
    # Master Bath: Shower (left), Toilet (mid), Vanity (right)
    parts.append('    <rect x="22" y="319" width="90" height="148" fill="#e0f2fe" fill-opacity="0.4"/>')
    parts.append('    <line x1="22" y1="319" x2="112" y2="467"/><line x1="112" y1="319" x2="22" y2="467"/>')
    parts.append('    <rect x="132" y="422" width="38" height="45" rx="14"/>')
    parts.append('    <rect x="190" y="415" width="84" height="52"/>')
    parts.append('    <ellipse cx="232" cy="441" rx="20" ry="14" fill="#ffffff"/>')
    # Main Bath: Bathtub (east), Toilet (NW), Vanity (west)
    parts.append('    <rect x="852" y="202" width="70" height="168" rx="18" fill="#e0f2fe" fill-opacity="0.5"/>')
    parts.append('    <rect x="704" y="152" width="48" height="38" rx="12"/>')
    parts.append('    <rect x="704" y="220" width="52" height="145"/>')
    parts.append('    <ellipse cx="730" cy="292" rx="14" ry="24" fill="#ffffff"/>')
    # Guest WC: Toilet (south), Sink (east)
    parts.append('    <rect x="967" y="725" width="38" height="48" rx="14"/>')
    parts.append('    <rect x="1012" y="640" width="27" height="44" rx="4"/>')
    parts.append('  </g>')

    # Built-in Closets
    parts.append('  <!-- Built-in Closets -->')
    for cl in PLAN["built_in_closets"]:
        x, y, w, h = cl["x"], cl["y"], cl["w"], cl["h"]
        parts.append(f'  <rect x="{x}" y="{y}" width="{w}" height="{h}" fill="#f1f5f9" stroke="#475569" stroke-width="1.5"/>')
        if w > h:
            parts.append(f'  <line x1="{x+4}" y1="{y+h/2}" x2="{x+w-4}" y2="{y+h/2}" stroke="#94a3b8" stroke-width="1.2"/>')
            for xx in range(int(x)+18, int(x+w)-10, 22):
                parts.append(f'  <line x1="{xx}" y1="{y+8}" x2="{xx+10}" y2="{y+h-8}" stroke="#cbd5e1" stroke-width="1"/>')
        else:
            parts.append(f'  <line x1="{x+w/2}" y1="{y+4}" x2="{x+w/2}" y2="{y+h-4}" stroke="#94a3b8" stroke-width="1.2"/>')
            for yy in range(int(y)+18, int(y+h)-10, 22):
                parts.append(f'  <line x1="{x+8}" y1="{yy}" x2="{x+w-8}" y2="{yy+10}" stroke="#cbd5e1" stroke-width="1"/>')

    # Walls
    parts.append('  <!-- Structural & Partition Walls -->')
    for w in PLAN["walls"]:
        fill = {"exterior": "url(#hatchExt)", "mamad": "url(#hatchMamad)", "interior": "#cbd5e1"}[w["type"]]
        sw = {"exterior": 2.4, "mamad": 3.0, "interior": 1.8}[w["type"]]
        stroke = "#0f172a" if w["type"] != "interior" else "#334155"
        parts.append(f'  <rect x="{w["x1"]}" y="{w["y1"]}" width="{w["x2"]-w["x1"]}" height="{w["y2"]-w["y1"]}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"/>')

    # Windows & Vitrines
    parts.append('  <!-- Windows & Glazing -->')
    for win in PLAN["windows"]:
        x1, y1, x2, y2 = win["x1"], win["y1"], win["x2"], win["y2"]
        stroke = "#0369a1" if not win.get("mamad") else "#b91c1c"
        fill = "#e0f2fe" if not win.get("louver") else "#e2e8f0"
        parts.append(f'  <rect x="{x1}" y="{y1}" width="{x2-x1}" height="{y2-y1}" fill="{fill}" stroke="{stroke}" stroke-width="1.8"/>')
        if (x2 - x1) >= (y2 - y1):
            ym = (y1 + y2) / 2
            parts.append(f'  <line x1="{x1}" y1="{ym-3}" x2="{x2}" y2="{ym-3}" stroke="{stroke}" stroke-width="1.4"/>')
            parts.append(f'  <line x1="{x1}" y1="{ym+3}" x2="{x2}" y2="{ym+3}" stroke="{stroke}" stroke-width="1.4"/>')
        else:
            xm = (x1 + x2) / 2
            parts.append(f'  <line x1="{xm-3}" y1="{y1}" x2="{xm-3}" y2="{y2}" stroke="{stroke}" stroke-width="1.4"/>')
            parts.append(f'  <line x1="{xm+3}" y1="{y1}" x2="{xm+3}" y2="{y2}" stroke="{stroke}" stroke-width="1.4"/>')

    # Doors & Swing Arcs
    parts.append('  <!-- Doors & Swing Arcs -->')
    open_vectors = {
        "door_entrance": (-100, 0),
        "door_master_suite": (-85, 0),
        "door_master_bath": (-78, 0),
        "door_mid_bed": (0, -80),
        "door_main_bath": (0, -75),
        "door_east_bed": (0, -80),
        "door_mamad": (85, 0),
        "door_guest_wc": (75, 0),
    }
    for d in PLAN["doors"]:
        hx, hy = d["hinge"]
        lx, ly = d["latch"]
        ox, oy = open_vectors[d["id"]]
        ex, ey = hx + ox, hy + oy
        r = math.hypot(ox, oy)
        col = "#b45309" if d["type"] == "entrance" else ("#b91c1c" if d["type"] == "mamad" else "#475569")
        # Determine sweep flag for 90° arc from (lx,ly) to (ex,ey) around (hx,hy)
        cross = (lx - hx) * (ey - hy) - (ly - hy) * (ex - hx)
        sweep = 1 if cross > 0 else 0
        parts.append(f'  <path d="M {lx} {ly} A {r:.1f} {r:.1f} 0 0 {sweep} {ex} {ey}" fill="none" stroke="{col}" stroke-width="1.4" stroke-dasharray="5,4"/>')
        parts.append(f'  <line x1="{hx}" y1="{hy}" x2="{ex}" y2="{ey}" stroke="{col}" stroke-width="3.2" stroke-linecap="round"/>')

    # Helper for crisp architectural dimension lines with 45° ticks
    parts.append('  <!-- Architectural Dimension Chains -->')
    def svg_h_dim(x1, x2, y_line, y_ext_from, label=None, color="#0f172a", interior=False):
        val = abs(x2 - x1)
        txt = label if label else f"{int(round(val))}"
        parts.append(f'  <g stroke="{color}" fill="{color}">')
        if not interior:
            parts.append(f'    <line x1="{x1}" y1="{y_ext_from}" x2="{x1}" y2="{y_line + (10 if y_line > y_ext_from else -10)}" stroke="#94a3b8" stroke-width="1"/>')
            parts.append(f'    <line x1="{x2}" y1="{y_ext_from}" x2="{x2}" y2="{y_line + (10 if y_line > y_ext_from else -10)}" stroke="#94a3b8" stroke-width="1"/>')
        parts.append(f'    <line x1="{x1-6}" y1="{y_line}" x2="{x2+6}" y2="{y_line}" stroke-width="1.3"/>')
        # 45-deg architectural ticks
        parts.append(f'    <line x1="{x1-6}" y1="{y_line+6}" x2="{x1+6}" y2="{y_line-6}" stroke-width="2.2"/>')
        parts.append(f'    <line x1="{x2-6}" y1="{y_line+6}" x2="{x2+6}" y2="{y_line-6}" stroke-width="2.2"/>')
        mx = (x1 + x2) / 2
        parts.append(f'    <rect x="{mx-22}" y="{y_line-19}" width="44" height="16" fill="#ffffff" fill-opacity="0.88" stroke="none"/>')
        parts.append(f'    <text x="{mx}" y="{y_line-6}" text-anchor="middle" font-size="14" font-weight="700" stroke="none">{txt}</text>')
        parts.append('  </g>')

    def svg_v_dim(y1, y2, x_line, x_ext_from, label=None, color="#0f172a", interior=False):
        val = abs(y2 - y1)
        txt = label if label else f"{int(round(val))}"
        parts.append(f'  <g stroke="{color}" fill="{color}">')
        if not interior:
            parts.append(f'    <line x1="{x_ext_from}" y1="{y1}" x2="{x_line + (10 if x_line > x_ext_from else -10)}" y2="{y1}" stroke="#94a3b8" stroke-width="1"/>')
            parts.append(f'    <line x1="{x_ext_from}" y1="{y2}" x2="{x_line + (10 if x_line > x_ext_from else -10)}" y2="{y2}" stroke="#94a3b8" stroke-width="1"/>')
        parts.append(f'    <line x1="{x_line}" y1="{y1-6}" x2="{x_line}" y2="{y2+6}" stroke-width="1.3"/>')
        parts.append(f'    <line x1="{x_line-6}" y1="{y1+6}" x2="{x_line+6}" y2="{y1-6}" stroke-width="2.2"/>')
        parts.append(f'    <line x1="{x_line-6}" y1="{y2+6}" x2="{x_line+6}" y2="{y2-6}" stroke-width="2.2"/>')
        my = (y1 + y2) / 2
        parts.append(f'    <g transform="translate({x_line-8},{my}) rotate(-90)">')
        parts.append('      <rect x="-22" y="-13" width="44" height="16" fill="#ffffff" fill-opacity="0.88" stroke="none"/>')
        parts.append(f'      <text x="0" y="0" text-anchor="middle" font-size="14" font-weight="700" stroke="none">{txt}</text>')
        parts.append('    </g>')
        parts.append('  </g>')

    # Exterior Dimension Chains
    # North (top)
    svg_h_dim(0, 1226, -110, 0, "1226", "#0f172a")
    svg_h_dim(0, 414, -55, 0, "414", "#1e3a8a")
    svg_h_dim(414, 699, -55, 0, "285", "#1e3a8a")
    svg_h_dim(699, 929, -55, 0, "230", "#1e3a8a")
    svg_h_dim(929, 1226, -55, 0, "297", "#1e3a8a")
    # South (bottom)
    svg_h_dim(-125, 897, 1295, 1179, "1022", "#0f172a")
    svg_h_dim(-125, 170, 1240, 1179, "295", "#1e3a8a")
    svg_h_dim(170, 897, 1240, 1179, "727", "#1e3a8a")
    # West (left)
    svg_v_dim(0, 1179, -245, -125, "1179", "#0f172a")
    svg_v_dim(0, 489, -185, 0, "489", "#1e3a8a")
    svg_v_dim(489, 1179, -185, -125, "690", "#1e3a8a")
    # East (right)
    svg_v_dim(0, 860, 1500, 1386, "860", "#0f172a")
    svg_v_dim(0, 414, 1440, 1226, "414", "#1e3a8a")
    svg_v_dim(414, 860, 1440, 1386, "446", "#1e3a8a")
    svg_v_dim(860, 1179, 1000, 897, "319", "#1e3a8a")

    # Interior exact room dimensions (crimson CAD interior color, clear of room labels)
    c_int = "#9f1239"
    svg_h_dim(22, 409, 286, 286, "387", c_int, True)
    svg_v_dim(22, 309, 44, 44, "287", c_int, True)
    svg_h_dim(22, 274, 340, 340, "252", c_int, True)
    svg_v_dim(319, 467, 130, 130, "148", c_int, True)
    svg_h_dim(419, 694, 286, 286, "275", c_int, True)
    svg_v_dim(22, 372, 610, 610, "350", c_int, True)
    svg_h_dim(704, 924, 165, 165, "220", c_int, True)
    svg_v_dim(137, 372, 845, 845, "235", c_int, True)
    svg_h_dim(934, 1204, 286, 286, "270", c_int, True)
    svg_v_dim(22, 371, 1022, 1022, "349", c_int, True)
    svg_h_dim(1064, 1361, 520, 520, "297", c_int, True)
    svg_v_dim(439, 835, 1152, 1152, "396", c_int, True)
    svg_h_dim(934, 1039, 595, 595, "105", c_int, True)
    svg_v_dim(555, 775, 1025, 1025, "220", c_int, True)
    svg_h_dim(192, 924, 502, 502, "732", c_int, True)
    svg_v_dim(477, 1157, 224, 224, "680", c_int, True)
    svg_h_dim(192, 687, 1068, 1068, "495", c_int, True)

    # Room Labels (Hebrew + Dimensions + m²)
    parts.append('  <!-- Room Labels -->')
    for r in PLAN["rooms"]:
        lx, ly = r["label_pos"]
        if r["id"] == "guest_wc":
            ly = 690
        elif r["id"] == "main_bath":
            ly = 278
            lx = 772
        area_m2 = (r["w"] * r["h"] + (r["extra_rect"]["w"] * r["extra_rect"]["h"] if "extra_rect" in r else 0)) / 10000.0
        box_w = 136 if r["id"] == "guest_wc" else 156
        parts.append(f'  <g text-anchor="middle">')
        parts.append(f'    <rect x="{lx-box_w/2:.0f}" y="{ly-24}" width="{box_w}" height="44" rx="5" fill="#ffffff" fill-opacity="0.92" stroke="#cbd5e1" stroke-width="0.9"/>')
        parts.append(f'    <text x="{lx}" y="{ly-6}" font-size="15.5" font-weight="700" fill="#0f172a" direction="rtl" unicode-bidi="embed">{r["name_he"]}</text>')
        parts.append(f'    <text x="{lx}" y="{ly+13}" font-size="12" font-weight="600" fill="#475569" direction="rtl" unicode-bidi="embed">{r["dim_label"]} ס"מ • {area_m2:.1f} מ"ר</text>')
        parts.append('  </g>')

    # Entrance Arrow & Label
    parts.append('''  <!-- Entrance Marker -->
  <g>
    <polygon points="908,1055 930,1043 930,1067" fill="#0f172a"/>
    <text x="985" y="1062" text-anchor="start" font-size="18" font-weight="800" fill="#0f172a" direction="rtl" unicode-bidi="embed">כניסה</text>
  </g>''')

    # Compass Rose / North Arrow (bottom-left below balcony)
    parts.append('''  <!-- North Arrow & Scale Bar -->
  <g transform="translate(-140, 1345)">
    <circle cx="0" cy="0" r="34" fill="#ffffff" stroke="#1e293b" stroke-width="2"/>
    <polygon points="0,-28 11,10 0,3 -11,10" fill="#0f172a"/>
    <text x="0" y="-40" text-anchor="middle" font-size="16" font-weight="800" fill="#0f172a">N | צפון</text>
  </g>
  <g transform="translate(-50, 1345)">
    <text x="0" y="-14" font-size="13" font-weight="700" fill="#334155">קנה מידה 1:50 (ס"מ)</text>
    <rect x="0" y="0" width="100" height="10" fill="#0f172a"/>
    <rect x="100" y="0" width="100" height="10" fill="#ffffff" stroke="#0f172a" stroke-width="1.5"/>
    <rect x="200" y="0" width="100" height="10" fill="#0f172a"/>
    <text x="0" y="26" font-size="12" fill="#334155">0</text>
    <text x="100" y="26" text-anchor="middle" font-size="12" fill="#334155">100</text>
    <text x="200" y="26" text-anchor="middle" font-size="12" fill="#334155">200</text>
    <text x="300" y="26" text-anchor="middle" font-size="12" fill="#334155">300 ס"מ</text>
  </g>''')

    # Legend (bottom-center)
    parts.append('''  <!-- Wall & Symbol Legend -->
  <g transform="translate(340, 1320)">
    <text x="0" y="-6" font-size="14" font-weight="700" fill="#0f172a">מקרא שרטוט:</text>
    <rect x="0" y="6" width="28" height="14" fill="url(#hatchExt)" stroke="#0f172a" stroke-width="1.5"/>
    <text x="38" y="18" font-size="12.5" fill="#334155">קיר חוץ (22 ס"מ)</text>
    <rect x="175" y="6" width="28" height="14" fill="url(#hatchMamad)" stroke="#0f172a" stroke-width="1.8"/>
    <text x="213" y="18" font-size="12.5" fill="#334155">קיר ממ"ד בטון מזוין (25 ס"מ)</text>
    <rect x="0" y="30" width="28" height="14" fill="#cbd5e1" stroke="#334155" stroke-width="1.3"/>
    <text x="38" y="42" font-size="12.5" fill="#334155">מחיצת פנים (10 ס"מ)</text>
    <rect x="175" y="30" width="28" height="14" fill="#e0f2fe" stroke="#0369a1" stroke-width="1.4"/>
    <text x="213" y="42" font-size="12.5" fill="#334155">חלון אלומיניום / ויטרינה טריפלקס</text>
  </g>''')

    # Architectural Title Block (bottom-right)
    parts.append('''  <!-- Title Block -->
  <g transform="translate(1035, 920)">
    <rect x="0" y="0" width="540" height="465" fill="#ffffff" stroke="#0f172a" stroke-width="2.5"/>
    <rect x="0" y="0" width="540" height="68" fill="#0f172a"/>
    <text x="518" y="34" text-anchor="start" font-size="22" font-weight="800" fill="#ffffff" direction="rtl" unicode-bidi="embed">ארז-תירוש | דוד אלעזר 5, רעננה</text>
    <text x="518" y="56" text-anchor="start" font-size="12.5" fill="#cbd5e1" direction="rtl" unicode-bidi="embed">תוכנית אדריכלית מדויקת עם מידות (AutoCAD DXF + מפרט טכני)</text>

    <!-- Apartment Key Metrics -->
    <line x1="0" y1="158" x2="540" y2="158" stroke="#cbd5e1" stroke-width="1.5"/>
    <line x1="145" y1="68" x2="145" y2="158" stroke="#cbd5e1" stroke-width="1.5"/>
    <text x="72" y="102" text-anchor="middle" font-size="15" font-weight="700" fill="#475569">דירה מס'</text>
    <text x="72" y="146" text-anchor="middle" font-size="44" font-weight="800" fill="#0f172a">17</text>

    <text x="518" y="96" text-anchor="start" font-size="15" font-weight="700" fill="#0f172a" direction="rtl" unicode-bidi="embed">קומה: 4  |  מספר חדרים: 5</text>
    <text x="518" y="121" text-anchor="start" font-size="15" font-weight="700" fill="#0f172a" direction="rtl" unicode-bidi="embed">שטח דירה: 132 מ"ר  |  מרפסת שמש: 20 מ"ר</text>
    <text x="518" y="146" text-anchor="start" font-size="13.5" fill="#334155" direction="rtl" unicode-bidi="embed">כיווני אוויר: צפון, מערב  |  גובה תקרה: 300 ס"מ</text>

    <!-- Specification Highlights -->
    <text x="518" y="186" text-anchor="start" font-size="15.5" font-weight="800" fill="#0f172a" direction="rtl" unicode-bidi="embed">עיקרי המפרט הטכני:</text>
    <g font-size="12" fill="#1e293b" text-anchor="start" direction="rtl" unicode-bidi="embed">
      <text x="518" y="212">• ריצוף גרניט פורצלן 100/100 או 120/60, נגד החלקה + חימום תת-רצפתי ברטובים</text>
      <text x="518" y="236">• מטבח סמל/אביבי, שיש אינפיניטי/קיסר, אי עם אינדוקציה, פרזול בלום, הכנה לתמי 4</text>
      <text x="518" y="260">• דלת כניסה רב-בריח מעוצבת, דלתות פנים פנדור/רב-בריח עם הלבשות רחבות</text>
      <text x="518" y="284">• חדרי רחצה: אסלות תלויות GROHE סמוי, ארון אמבטיה תלוי וכיור אינטגרלי</text>
      <text x="518" y="308">• אלומיניום: זיגוג טריפלקס/בידודית, תריס גלילה חשמלי ורשתות (למעט ממ"ד ורחצה)</text>
      <text x="518" y="332">• מיזוג אוויר אינוורטר מיני מרכזי, חשמל חכם, אינטרקום מסך צבעוני</text>
      <text x="518" y="356">• מרפסת שמש 20 מ"ר: ריצוף דמוי דק, מאוורר תקרה + מאור, נקודות מים וגז</text>
    </g>

    <line x1="0" y1="382" x2="540" y2="382" stroke="#cbd5e1" stroke-width="1.5"/>
    <text x="518" y="408" text-anchor="start" font-size="12" font-weight="700" fill="#475569" direction="rtl" unicode-bidi="embed">יחידות מידה: סנטימטרים (ס"מ)  |  קנה מידה: 1:50  |  פורמט: DXF R2010 + SVG</text>
    <text x="518" y="432" text-anchor="start" font-size="11.5" fill="#64748b" direction="rtl" unicode-bidi="embed">מידות פנים מסומנות באדום; מידות מעטפת ושרשראות חוץ בכחול/שחור</text>
    <text x="518" y="452" text-anchor="start" font-size="11" fill="#94a3b8" direction="rtl" unicode-bidi="embed">השרטוט והדמיית ה-3D מבוססים על תוכנית המכר והמפרט הטכני של מתחם ארז-תירוש</text>
  </g>
</svg>''')

    OUT_SVG.write_text("\n".join(parts), encoding="utf-8")
    print(f"Saved Dimensioned SVG Blueprint: {OUT_SVG} ({OUT_SVG.stat().st_size:,} bytes)")


if __name__ == "__main__":
    build_dxf()
    build_svg()
