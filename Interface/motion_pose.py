"""Extract person skeletons from the webcam and motion clips, then compare tracks."""
from __future__ import annotations

import json
import math
import os
import threading
import time
from pathlib import Path

import numpy as np


class MotionPosePipeline:
    def __init__(self, project_root: Path, motion_records: list[dict]):
        self.root = project_root.resolve()
        self.records = motion_records
        self.cache_path = self.root / "generated" / "video_skeletons.json"
        self.lock = threading.Lock()
        self.model = None
        # most accurate model, loaded on first use for archive videos (not for the live webcam, where speed matters)
        self.precise_model = None
        self.precise_lock = threading.Lock()
        self.precise_name = os.environ.get("PRECISE_POSE_MODEL", "yolo11x-pose.pt")
        self.index = {}
        self.state = {"model": "loading", "index": "waiting", "progress": 0, "total": len(motion_records), "error": None}
        threading.Thread(target=self._prepare, name="pose-index-builder", daemon=True).start()

    def status(self) -> dict:
        return dict(self.state)

    def _prepare(self) -> None:
        try:
            from ultralytics import YOLO
            model_path = os.environ.get("POSE_MODEL_PATH") or str(self.root / "yolov8n-pose.pt")
            if not Path(model_path).is_file() and not os.environ.get("POSE_MODEL_PATH"):
                model_path = "yolov8n-pose.pt"  # Ultralytics can fetch this official checkpoint on first use.
            self.model = YOLO(model_path)
            self.state["model"] = "ready"
        except Exception as exc:
            self.state.update(model="error", index="error", error=f"Could not load the pose model: {exc}")
            return
        # Kinematic signatures are loaded from motion_catalog.json by the UI;
        # video clips no longer need a slow second pose-indexing pass at startup.
        self.index = {}
        self.state.update(index="ready", progress=len(self.records))

    @staticmethod
    def _descriptor(xy: np.ndarray, confidence: np.ndarray, box: np.ndarray) -> list[list[float] | None]:
        points = []
        for i in range(min(17, len(xy))):
            if confidence[i] < 0.18:
                points.append(None)
            else:
                points.append([float(xy[i][0]), float(xy[i][1])])
        if len(points) < 17:
            points.extend([None] * (17 - len(points)))
        hip = [points[11], points[12]]
        shoulders = [points[5], points[6]]
        if all(hip):
            center = np.mean(np.array(hip), axis=0)
        elif all(shoulders):
            center = np.mean(np.array(shoulders), axis=0)
        else:
            center = np.array([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2])
        torso = np.linalg.norm(np.array(shoulders[0]) - np.array(hip[0])) if all(shoulders) and all(hip) else 0
        scale = max(float(torso), float(box[3] - box[1]) * 0.28, 0.05)
        return [None if point is None else [round(float((point[0] - center[0]) / scale), 4), round(float((point[1] - center[1]) / scale), 4)] for point in points]

    def _precise(self):
        with self.precise_lock:
            if self.precise_model is None:
                try:
                    from ultralytics import YOLO
                    self.precise_model = YOLO(self.precise_name)   # Ultralytics downloads the checkpoint on first use
                except Exception:
                    self.precise_model = False                     # stay with the fast model
        return self.precise_model or None

    def _predict(self, frame, imgsz: int = 416, precise: bool = False) -> dict | None:
        import cv2
        model = self._precise() if precise else None
        with self.lock:
            if model is not None:
                result = model.predict(frame, imgsz=960, conf=0.2, verbose=False)[0]
            else:
                result = self.model.predict(frame, imgsz=imgsz, conf=0.25, verbose=False)[0]
        if result.boxes is None or len(result.boxes) == 0 or result.keypoints is None:
            return None
        boxes = result.boxes.xyxy.cpu().numpy()
        index = int(np.argmax((boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])))
        height, width = frame.shape[:2]
        xy = result.keypoints.xy[index].cpu().numpy()
        confidence = result.keypoints.conf[index].cpu().numpy() if result.keypoints.conf is not None else np.ones(len(xy))
        points = [{"x": float(x / width), "y": float(y / height), "confidence": float(confidence[i])} if confidence[i] >= 0.18 else None for i, (x, y) in enumerate(xy[:17])]
        points.extend([None] * (17 - len(points)))
        return {"points": points, "descriptor": self._descriptor(xy, confidence, boxes[index]), "box": [float(boxes[index][0] / width), float(boxes[index][1] / height), float(boxes[index][2] / width), float(boxes[index][3] / height)]}

    def webcam_frame(self, encoded_jpeg: bytes, precise: bool = False) -> dict:
        import cv2
        import numpy as np
        frame = cv2.imdecode(np.frombuffer(encoded_jpeg, dtype=np.uint8), cv2.IMREAD_COLOR)
        if frame is None:
            raise ValueError("Webcam frame could not be decoded.")
        # live frames use a smaller input size: faster answers keep the deformation in step with the body
        pose = self._predict(frame, imgsz=320, precise=precise)
        return {"detected": bool(pose), "precise": bool(precise and self.precise_model), **(pose or {})}

    def _extract_clip(self, path: Path, samples: int) -> list:
        import cv2
        capture = cv2.VideoCapture(str(path))
        count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
        if count < 1:
            capture.release()
            return []
        indices = np.linspace(0, count - 1, min(samples, count)).astype(int)
        sequence = []
        for frame_index in indices:
            capture.set(cv2.CAP_PROP_POS_FRAMES, int(frame_index))
            ok, frame = capture.read()
            if ok:
                pose = self._predict(frame)
                if pose:
                    sequence.append(pose["descriptor"])
        capture.release()
        return sequence

    @staticmethod
    def _frame_distance(left: list, right: list) -> float:
        values = []
        for a, b in zip(left, right):
            if a is None or b is None:
                continue
            values.append(math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2))
        return float(np.mean(values)) if values else 2.0

    @classmethod
    def _dtw(cls, left: list, right: list) -> float:
        if not left or not right:
            return 2.0
        rows, cols = len(left), len(right)
        table = [[float("inf")] * (cols + 1) for _ in range(rows + 1)]
        table[0][0] = 0.0
        for i in range(1, rows + 1):
            for j in range(1, cols + 1):
                cost = cls._frame_distance(left[i - 1], right[j - 1])
                table[i][j] = cost + min(table[i - 1][j], table[i][j - 1], table[i - 1][j - 1])
        return table[rows][cols] / (rows + cols)

    def match(self, webcam_sequence: list[list]) -> list[dict]:
        if self.state["model"] != "ready":
            raise RuntimeError(self.state.get("error") or "Pose model is still loading.")
        if self.state["index"] != "ready":
            progress = self.state.get("progress", 0)
            raise RuntimeError(self.state.get("error") or f"Video skeletons are being analysed ({progress}/{self.state['total']}). Try again shortly.")
        sequence = [frame for frame in webcam_sequence if isinstance(frame, list) and len(frame) >= 17]
        if len(sequence) < 4:
            raise ValueError("Capture at least four detected poses before matching.")
        scored = []
        for filename, clip_sequence in self.index.items():
            distance = self._dtw(sequence, clip_sequence)
            scored.append({"filename": filename, "distance": round(distance, 4), "similarity": round(100 * math.exp(-distance), 1)})
        return sorted(scored, key=lambda row: row["distance"])[:5]
