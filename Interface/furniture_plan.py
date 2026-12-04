"""Parametric furniture plans from YOLO detections.

Pure Python (no Blender): turns one detection (label, bbox_norm, color_rgba) plus the
photo's pixel size into a list of simple parts. blender_furniture.py builds the parts.

Coordinates are metres, Y up, the piece standing on y = 0, its front facing +z and
centred on x = 0 / z = 0. Each part:
    {"shape": "box" | "cyl" | "sphere", "size": [...], "at": [x, y, z], "soft": 0..1, "tone": 0..1}
  box     size = [width, height, depth], at = centre
  cyl     size = [bottom radius, height, top radius], at = centre
  sphere  size = [radius], at = centre
  soft    bevel amount (0 = sharp, 1 = cushion)
  tone    how much darker than the main colour (0 = main colour, 1 = darkest)
"""
from __future__ import annotations

import struct
from pathlib import Path

# Detection labels folded into one name per furniture type (same table as gesture_room.js)
LABEL_ALIAS = {
    "sofa": "couch", "couch": "couch", "armchair": "armchair", "arm chair": "armchair", "chair": "chair",
    "stool": "stool", "bench": "bench", "bed": "bed", "dining table": "dining table", "desk": "dining table",
    "table": "table", "coffee table": "table", "side table": "table", "nightstand": "nightstand",
    "bedside table": "nightstand", "cabinet": "cabinet", "sideboard": "cabinet", "dresser": "cabinet",
    "drawer": "cabinet", "shelf": "shelf", "bookshelf": "shelf", "bookcase": "shelf", "wardrobe": "wardrobe",
    "closet": "wardrobe", "carpet": "carpet", "rug": "carpet", "lamp": "lamp", "floor lamp": "lamp",
    "potted plant": "potted plant", "plant": "potted plant", "tv": "tv", "television": "tv",
    "toilet": "toilet", "sink": "sink", "refrigerator": "refrigerator", "fridge": "refrigerator",
    "oven": "oven", "stove": "oven", "microwave": "microwave",
}


def canonical(label: str) -> str | None:
    return LABEL_ALIAS.get(str(label or "").strip().lower())


def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


def image_size(path: Path) -> tuple[int, int] | None:
    """Pixel size of a JPEG or PNG without any imaging library (Blender's Python has none)."""
    try:
        data = path.read_bytes()
    except OSError:
        return None
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        w, h = struct.unpack(">II", data[16:24])
        return w, h
    if data[:2] == b"\xff\xd8":
        i = 2
        while i + 9 < len(data):
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                i += 2
                continue
            seg = struct.unpack(">H", data[i + 2:i + 4])[0]
            if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                h, w = struct.unpack(">HH", data[i + 5:i + 9])
                return w, h
            i += 2 + seg
    return None


def box(w, h, d, x=0.0, y0=0.0, z=0.0, soft=0.0, tone=0.0):
    return {"shape": "box", "size": [w, h, d], "at": [x, y0 + h / 2, z], "soft": soft, "tone": tone}


def cyl(rb, h, x=0.0, y0=0.0, z=0.0, rt=None, soft=0.0, tone=0.0):
    return {"shape": "cyl", "size": [rb, h, rb if rt is None else rt], "at": [x, y0 + h / 2, z], "soft": soft, "tone": tone}


def sphere(r, x=0.0, y0=0.0, z=0.0, tone=0.0):
    return {"shape": "sphere", "size": [r], "at": [x, y0 + r, z], "soft": 0.0, "tone": tone}


def legs(w, d, h, inset=0.06, r=0.022, tone=0.6):
    return [cyl(r, h, sx * (w / 2 - inset), 0, sz * (d / 2 - inset), tone=tone) for sx in (-1, 1) for sz in (-1, 1)]


def plan_piece(label: str, aspect: float) -> dict | None:
    """aspect = box width / box height in pixels, used to pick the proportions."""
    a = clamp(aspect, 0.15, 8.0)
    parts: list[dict] = []
    if label == "couch":
        W = clamp(a * 0.82 * 0.9, 1.5, 3.2)
        n = int(clamp(round(W / 0.68), 2, 4))
        D, seat_w = 0.92, (W - 0.36) / n
        parts += legs(W - 0.1, D - 0.1, 0.1, tone=0.7)
        parts.append(box(W, 0.2, D, 0, 0.1, 0, soft=0.25, tone=0.15))
        for i in range(n):
            x = -W / 2 + 0.18 + seat_w * (i + 0.5)
            parts.append(box(seat_w - 0.02, 0.17, D - 0.24, x, 0.3, 0.1, soft=1))
            parts.append(box(seat_w - 0.02, 0.42, 0.2, x, 0.3, -D / 2 + 0.16, soft=1))
        for sx in (-1, 1):
            parts.append(box(0.18, 0.55, D, sx * (W / 2 - 0.09), 0.1, 0, soft=0.7))
        return {"type": label, "dims": [W, 0.82, D], "parts": parts}
    if label == "armchair":
        W, D = clamp(a * 0.85 * 0.8, 0.72, 1.0), 0.85
        parts += legs(W - 0.08, D - 0.08, 0.12, tone=0.7)
        parts.append(box(W, 0.18, D, 0, 0.12, 0, soft=0.3, tone=0.15))
        parts.append(box(W - 0.34, 0.15, D - 0.2, 0, 0.3, 0.08, soft=1))
        parts.append(box(W - 0.34, 0.45, 0.18, 0, 0.3, -D / 2 + 0.14, soft=1))
        for sx in (-1, 1):
            parts.append(box(0.16, 0.5, D, sx * (W / 2 - 0.08), 0.12, 0, soft=0.8))
        return {"type": label, "dims": [W, 0.8, D], "parts": parts}
    if label == "chair":
        W = 0.46
        parts += legs(W, W, 0.45, inset=0.04, r=0.018, tone=0.6)
        parts.append(box(W, 0.05, W, 0, 0.45, 0, soft=0.3))
        parts.append(box(W, 0.42, 0.04, 0, 0.5, -W / 2 + 0.02, soft=0.2))
        return {"type": label, "dims": [W, 0.92, W], "parts": parts}
    if label == "stool":
        H = clamp(0.36 / max(a, 0.3), 0.42, 0.75)
        parts.append(cyl(0.17, 0.05, 0, H - 0.05, 0, soft=0.4))
        parts += [cyl(0.018, H - 0.05, sx * 0.11, 0, sz * 0.11, tone=0.5) for sx in (-1, 1) for sz in (-1, 1)]
        return {"type": label, "dims": [0.34, H, 0.34], "parts": parts}
    if label == "bench":
        W = clamp(a * 0.45, 0.8, 1.6)
        parts += legs(W, 0.38, 0.4, tone=0.5)
        parts.append(box(W, 0.06, 0.38, 0, 0.4, 0, soft=0.2))
        return {"type": label, "dims": [W, 0.46, 0.38], "parts": parts}
    if label == "bed":
        W = clamp(a * 0.6, 1.2, 1.9)
        L = 2.05
        parts.append(box(W, 0.28, L, 0, 0.05, 0, soft=0.2, tone=0.2))
        parts += legs(W, L, 0.05, tone=0.7)
        parts.append(box(W - 0.06, 0.22, L - 0.08, 0, 0.33, 0.02, soft=0.8))
        parts.append(box(W + 0.06, 1.0, 0.08, 0, 0, -L / 2 - 0.02, soft=0.3, tone=0.15))
        pillows = 2 if W >= 1.35 else 1
        for i in range(pillows):
            x = 0 if pillows == 1 else (i - 0.5) * (W / 2)
            parts.append(box(W / pillows - 0.16, 0.13, 0.36, x, 0.55, -L / 2 + 0.3, soft=1))
        parts.append(box(W + 0.02, 0.05, 1.0, 0, 0.53, L / 2 - 0.52, soft=0.6, tone=0.1))
        return {"type": label, "dims": [W, 1.0, L], "parts": parts}
    if label == "dining table":
        H = 0.74
        W = clamp(a * H * 0.9, 0.9, 2.2)
        D = 0.8 if W > 1.0 else W
        parts.append(box(W, 0.04, D, 0, H - 0.04, 0, soft=0.1))
        parts += [box(0.05, H - 0.04, 0.05, sx * (W / 2 - 0.07), 0, sz * (D / 2 - 0.07), tone=0.5) for sx in (-1, 1) for sz in (-1, 1)]
        return {"type": label, "dims": [W, H, D], "parts": parts}
    if label == "table":
        H = 0.42
        W = clamp(a * H * 0.9, 0.5, 1.3)
        if a < 2.2:  # round coffee table
            parts.append(cyl(W / 2, 0.04, 0, H - 0.04, 0, soft=0.2))
            parts.append(cyl(0.05, H - 0.04, 0, 0, 0, tone=0.5))
            parts.append(cyl(0.2, 0.02, 0, 0, 0, tone=0.5))
            return {"type": label, "dims": [W, H, W], "parts": parts}
        D = 0.55
        parts.append(box(W, 0.04, D, 0, H - 0.04, 0, soft=0.1))
        parts.append(box(W - 0.08, 0.02, D - 0.08, 0, 0.12, 0, tone=0.2))
        parts += legs(W, D, H - 0.04, inset=0.04, r=0.02, tone=0.5)
        return {"type": label, "dims": [W, H, D], "parts": parts}
    if label == "nightstand":
        parts.append(box(0.45, 0.52, 0.4, 0, 0.06, 0, soft=0.1))
        parts += legs(0.45, 0.4, 0.06, inset=0.04, r=0.015, tone=0.6)
        parts.append(box(0.41, 0.005, 0.01, 0, 0.32, 0.2, tone=0.8))
        return {"type": label, "dims": [0.45, 0.58, 0.4], "parts": parts}
    if label == "cabinet":
        if a >= 1.3:  # low sideboard
            H = 0.78
            W = clamp(a * H * 0.9, 0.8, 2.2)
        else:  # tall cabinet
            W = 0.8
            H = clamp(W / max(a, 0.3) * 0.9, 0.9, 2.0)
        D = 0.45
        parts.append(box(W, H - 0.1, D, 0, 0.1, 0, soft=0.05))
        parts += legs(W, D, 0.1, inset=0.05, r=0.018, tone=0.6)
        doors = int(clamp(round(W / 0.45), 1, 5))
        for i in range(1, doors):
            parts.append(box(0.006, H - 0.16, 0.01, -W / 2 + W * i / doors, 0.13, D / 2, tone=0.8))
        return {"type": label, "dims": [W, H, D], "parts": parts}
    if label == "shelf":
        H = 1.8 if a < 0.9 else 0.9
        W = clamp(a * H * 0.9, 0.4, 2.0)
        D = 0.35
        for sx in (-1, 1):
            parts.append(box(0.025, H, D, sx * (W / 2 - 0.0125), 0, 0))
        parts.append(box(W, H, 0.012, 0, 0, -D / 2 + 0.006, tone=0.15))
        n = int(clamp(round(H / 0.36), 2, 6))
        for i in range(n + 1):
            parts.append(box(W - 0.05, 0.025, D, 0, min(H - 0.025, i * H / n), 0))
        return {"type": label, "dims": [W, H, D], "parts": parts}
    if label == "wardrobe":
        H = 2.0
        W = clamp(a * H * 0.9, 0.8, 2.4)
        D = 0.6
        parts.append(box(W, H - 0.06, D, 0, 0.06, 0, soft=0.05))
        parts.append(box(W - 0.04, 0.06, D - 0.04, 0, 0, 0, tone=0.6))
        doors = int(clamp(round(W / 0.5), 2, 5))
        for i in range(1, doors):
            parts.append(box(0.006, H - 0.12, 0.01, -W / 2 + W * i / doors, 0.09, D / 2, tone=0.8))
        return {"type": label, "dims": [W, H, D], "parts": parts}
    if label == "lamp":
        if a < 0.55:  # floor lamp
            H = 1.55
            parts.append(cyl(0.15, 0.03, tone=0.6))
            parts.append(cyl(0.012, H - 0.3, 0, 0.03, 0, tone=0.6))
            parts.append(cyl(0.22, 0.3, 0, H - 0.3, 0, rt=0.15, soft=0.1))
        else:  # table lamp
            H = 0.55
            parts.append(cyl(0.09, 0.04, tone=0.5))
            parts.append(cyl(0.012, 0.3, 0, 0.04, 0, tone=0.5))
            parts.append(cyl(0.16, 0.22, 0, 0.33, 0, rt=0.11, soft=0.1))
        return {"type": label, "dims": [0.44, H, 0.44], "parts": parts}
    if label == "potted plant":
        H = clamp(0.5 / max(a, 0.3), 0.5, 1.6)
        pot = clamp(H * 0.28, 0.2, 0.42)
        parts.append(cyl(pot * 0.42, pot, rt=pot * 0.55, soft=0.2, tone=0.3))
        crown = (H - pot) / 2
        parts.append(sphere(crown * 0.95, 0, pot - 0.02, 0, tone=0.1))
        parts.append(sphere(crown * 0.6, crown * 0.45, pot + crown * 0.5, crown * 0.2, tone=0.1))
        parts.append(sphere(crown * 0.55, -crown * 0.4, pot + crown * 0.7, -crown * 0.25, tone=0.1))
        return {"type": label, "dims": [crown * 2, H, crown * 2], "parts": parts}
    if label == "tv":
        W = clamp(a * 0.62 * 0.9, 0.8, 1.8)
        Hs = W / 1.78
        parts.append(box(W + 0.4, 0.45, 0.4, 0, 0, 0, soft=0.05, tone=0.1))
        parts.append(box(W, Hs, 0.05, 0, 0.55, -0.05, tone=0.9))
        parts.append(box(0.3, 0.1, 0.18, 0, 0.45, -0.05, tone=0.8))
        return {"type": label, "dims": [W + 0.4, 0.55 + Hs, 0.4], "parts": parts}
    if label == "carpet":
        W = clamp(a * 0.6, 1.4, 3.0)
        D = clamp(W * 0.66, 1.0, 2.2)
        parts.append(box(W, 0.012, D, soft=0.3))
        return {"type": label, "dims": [W, 0.012, D], "parts": parts}
    if label == "toilet":
        parts.append(box(0.38, 0.4, 0.5, 0, 0, 0.05, soft=0.9))
        parts.append(box(0.4, 0.36, 0.17, 0, 0.4, -0.19, soft=0.5))
        parts.append(box(0.38, 0.03, 0.44, 0, 0.4, 0.07, soft=0.8, tone=0.1))
        return {"type": label, "dims": [0.4, 0.76, 0.6], "parts": parts}
    if label == "sink":
        parts.append(box(0.6, 0.8, 0.46, 0, 0, 0, soft=0.05, tone=0.2))
        parts.append(box(0.62, 0.08, 0.48, 0, 0.8, 0, soft=0.6))
        parts.append(cyl(0.015, 0.2, 0, 0.88, -0.17, tone=0.7))
        return {"type": label, "dims": [0.62, 1.08, 0.48], "parts": parts}
    if label == "refrigerator":
        H = clamp(0.7 / max(a, 0.2), 1.5, 2.0)
        parts.append(box(0.7, H, 0.66, soft=0.1))
        parts.append(box(0.68, 0.006, 0.01, 0, H * 0.62, 0.33, tone=0.8))
        parts.append(box(0.025, 0.4, 0.03, 0.28, H * 0.68, 0.345, tone=0.6))
        return {"type": label, "dims": [0.7, H, 0.66], "parts": parts}
    if label == "oven":
        parts.append(box(0.6, 0.88, 0.6, soft=0.05))
        parts.append(box(0.5, 0.36, 0.01, 0, 0.3, 0.3, tone=0.8))
        parts.append(box(0.5, 0.02, 0.03, 0, 0.72, 0.31, tone=0.6))
        return {"type": label, "dims": [0.6, 0.88, 0.6], "parts": parts}
    if label == "microwave":
        parts.append(box(0.6, 0.8, 0.45, soft=0.05, tone=0.1))
        parts.append(box(0.5, 0.3, 0.38, 0, 0.8, 0, soft=0.15))
        parts.append(box(0.3, 0.2, 0.01, -0.05, 0.85, 0.19, tone=0.8))
        return {"type": label, "dims": [0.6, 1.1, 0.45], "parts": parts}
    return None


def colour_of(det: dict) -> list[float]:
    c = det.get("color_rgba") or [0.92, 0.91, 0.89, 1.0]
    return [float(c[0]), float(c[1]), float(c[2])]


def collect_jobs(report: list, images_dir: Path, min_conf: float = 0.45, min_area: float = 0.01,
                 per_image: int = 4, labels: set[str] | None = None) -> list[dict]:
    """One job per usable detection, the most confident and largest pieces first."""
    jobs = []
    for record in report:
        filename = Path(record.get("filename", "")).name
        if not filename or not (images_dir / filename).is_file():
            continue
        size = image_size(images_dir / filename) or (1, 1)
        stem = Path(filename).stem
        picked, seen = [], set()
        for idx, det in enumerate(record.get("detections", [])):
            label = canonical(det.get("label"))
            bb = det.get("bbox_norm")
            if not label or not bb or len(bb) != 4 or float(det.get("confidence", 0)) < min_conf:
                continue
            if labels and label not in labels:
                continue
            area = float(bb[2]) * float(bb[3])
            if area < min_area:
                continue
            aspect = (float(bb[2]) * size[0]) / max(1e-6, float(bb[3]) * size[1])
            picked.append((float(det.get("confidence", 0)) * (0.5 + area), idx, label, aspect, det))
        picked.sort(key=lambda p: p[0], reverse=True)
        for _, idx, label, aspect, det in picked:
            if label in seen or len(seen) >= per_image:
                continue  # one piece per type per photo
            seen.add(label)
            plan = plan_piece(label, aspect)
            if not plan:
                continue
            safe = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in stem)[:60].strip("_")
            jobs.append({
                "file": f"{safe}__{idx:02d}_{label.replace(' ', '-')}.glb",
                "image": filename, "image_path": "Images_Valid/" + filename,
                "room": record.get("room_type", ""), "label": label, "source_label": det.get("label"),
                "confidence": round(float(det.get("confidence", 0)), 3), "bbox_norm": det.get("bbox_norm"),
                "aspect": round(aspect, 3), "color": colour_of(det), "plan": plan,
            })
    return jobs
