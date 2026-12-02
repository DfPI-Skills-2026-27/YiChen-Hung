import cv2
import json
import time
from pathlib import Path
import numpy as np
from ultralytics import YOLO

WORKSHOP_DIR = Path(r"C:\Users\yiche\Desktop\coding\workshop3")
IKEA_DIR = WORKSHOP_DIR / "workshop3_data" / "ikea_kitchen_498" / "images"
SHARED_JSON = WORKSHOP_DIR / "workshop3_outputs" / "live_kitchen_stream.json"
SHARED_JSON.parent.mkdir(parents=True, exist_ok=True)

all_images = sorted([str(p) for p in IKEA_DIR.glob("*.*") if p.suffix.lower() in {".jpg", ".png", ".webp"}])
counter_imgs = [i for i in all_images if any(k in i.lower() for k in ["top", "worktop", "table", "board"])] or all_images[:30]
cabinet_imgs = [i for i in all_images if any(k in i.lower() for k in ["front", "door", "drawer", "cabinet"])] or all_images[30:60]
upper_imgs   = [i for i in all_images if any(k in i.lower() for k in ["wall", "shelf", "rack", "glass"])] or all_images[60:90]

model = YOLO("yolov8n-pose.pt")
cap = cv2.VideoCapture(0)

print("Webcam active. Press 'q' in the camera window to stop.")

while cap.isOpened():
    ret, frame = cap.read()
    if not ret:
        break

    frame = cv2.flip(frame, 1)
    h, w = frame.shape[:2]
    results = model(frame, verbose=False)
    payload = {"timestamp": time.time(), "modules": []}

    if len(results) > 0 and results[0].keypoints is not None and len(results[0].keypoints.xy) > 0:
        kpts = results[0].keypoints.xy[0].cpu().numpy()
        confs = results[0].keypoints.conf[0].cpu().numpy() if results[0].keypoints.conf is not None else np.ones(17)

        lwrist, rwrist = kpts[9], kpts[10]
        lconf, rconf = confs[9], confs[10]

        def to_b3d(pt):
            return [round(((pt[0] / w) - 0.5) * 8.0, 2), 0.0, round((1.0 - (pt[1] / h)) * 3.5, 2)]

        # Gesture A: Both hands low -> Countertop
        if lconf > 0.4 and rconf > 0.4 and (lwrist[1] + rwrist[1]) / (2 * h) > 0.45:
            pos_l, pos_r = to_b3d(lwrist), to_b3d(rwrist)
            span = abs(lwrist[0] - rwrist[0]) / w
            payload["modules"].append({
                "type": "countertop",
                "position": [(pos_l[0] + pos_r[0]) / 2, 1.2, (pos_l[2] + pos_r[2]) / 2],
                "size": [max(round(span * 6.0, 2), 1.5), 1.0, 0.15],
                "image": counter_imgs[int(time.time() * 2) % len(counter_imgs)],
                "extrude_depth": 0.3
            })

        # Gesture B: Right hand mid-level -> Base Cabinet
        if rconf > 0.4 and rwrist[1] / h > 0.35:
            pos = to_b3d(rwrist)
            payload["modules"].append({
                "type": "base_cabinet",
                "position": [pos[0], 0.8, pos[2] * 0.5],
                "size": [0.9, 0.7, max(pos[2], 0.8)],
                "image": cabinet_imgs[int(abs(pos[0]) * 5) % len(cabinet_imgs)],
                "extrude_depth": 0.2
            })

        # Gesture C: Left hand raised high -> Wall Cabinet
        if lconf > 0.4 and lwrist[1] / h < 0.35:
            pos = to_b3d(lwrist)
            payload["modules"].append({
                "type": "wall_cabinet",
                "position": [pos[0], 0.5, max(pos[2], 2.2)],
                "size": [0.8, 0.5, 0.8],
                "image": upper_imgs[int(abs(pos[0]) * 5) % len(upper_imgs)],
                "extrude_depth": 0.15
            })

    with open(SHARED_JSON, "w", encoding="utf-8") as f:
        json.dump(payload, f)

    annotated = results[0].plot() if len(results) > 0 else frame
    cv2.putText(annotated, f"Modules: {len(payload['modules'])}", (20, 40),
                cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 255, 0), 2)
    cv2.imshow("Webcam Spatial Synthesizer", annotated)

    if cv2.waitKey(1) & 0xFF == ord('q'):
        break

cap.release()
cv2.destroyAllWindows()
