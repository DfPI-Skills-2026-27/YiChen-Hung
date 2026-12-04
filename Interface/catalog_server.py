"""Local HTTP layer for the cross-modal catalogue interface and MCP bridge."""
from __future__ import annotations

import base64
import datetime
import json
import mimetypes
import os
import re
import secrets
import shutil
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "ikea"
GENERATED = ROOT / "generated"
INDEX = GENERATED / "catalog_index.json"
HISTORY = GENERATED / "history"          # every Gesture Room result, one folder each
HISTORY_ID = re.compile(r"[0-9]{8}-[0-9]{6}-[0-9a-f]{6}")
HISTORY_KEY = re.compile(r"[a-z0-9_]{1,40}")
mimetypes.add_type("image/svg+xml", ".svg")   # Windows does not always know .svg
PORT = int(os.environ.get("CATALOG_PORT", "8766"))
# Front-end scripts served from the project folder (Gesture Room adds the last two)
STATIC_SCRIPTS = {"/catalog_app.js", "/gesture_plans.js", "/gesture_room.js", "/results_history.js"}


def ensure_index() -> None:
    sources = [ROOT / "build_catalog.py", DATA / "yolo_object_analysis.json", DATA / "motion_catalog.json", DATA / "auto_catalog.json",
               DATA / "Models_Objects" / "objects_manifest.json"]
    newest = max(path.stat().st_mtime for path in sources if path.is_file())
    if not INDEX.is_file() or INDEX.stat().st_mtime < newest:
        subprocess.run([sys.executable, str(ROOT / "build_catalog.py")], check=True)


ensure_index()
CATALOG = json.loads(INDEX.read_text(encoding="utf-8"))
ITEMS = CATALOG["items"]
BY_ID = {item["id"]: item for item in ITEMS}
# Search text is built once at start-up instead of on every keystroke
SEARCH_TEXT = {item["id"]: " ".join([item.get("title", ""), item.get("room", ""), item.get("room", "").replace("_", " "), " ".join(item.get("objects", [])), " ".join(item.get("tags", [])), " ".join(item.get("search_terms", []))]).casefold() for item in ITEMS}
MOTION_ROWS = json.loads((DATA / "motion_catalog.json").read_text(encoding="utf-8"))
from motion_pose import MotionPosePipeline

POSE_PIPELINE = MotionPosePipeline(ROOT, MOTION_ROWS)


def save_history(data: dict) -> dict:
    """Stores one result: its pictures as PNG/JPG/SVG files and its details in record.json."""
    now = datetime.datetime.now()
    hid = now.strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(3)
    folder = HISTORY / hid
    folder.mkdir(parents=True)
    files = {}
    for key, value in list((data.get("images") or {}).items())[:30]:
        match = re.fullmatch(r"data:image/(png|jpeg);base64,(.+)", str(value or ""), re.S)
        if not HISTORY_KEY.fullmatch(key) or not match: continue
        name = f"{key}.{'png' if match.group(1) == 'png' else 'jpg'}"
        (folder / name).write_bytes(base64.b64decode(match.group(2)))
        files[key] = f"/generated/history/{hid}/{name}"
    for key, value in list((data.get("svgs") or {}).items())[:10]:
        text = str(value or "")
        if not HISTORY_KEY.fullmatch(key) or not text.lstrip().startswith("<svg"): continue
        (folder / f"{key}.svg").write_text(text, encoding="utf-8")
        files[key] = f"/generated/history/{hid}/{key}.svg"
    model = re.fullmatch(r"data:[\w/+.-]*;base64,(.+)", str(data.get("model") or ""), re.S)
    if model:
        blob = base64.b64decode(model.group(1))
        if blob[:4] == b"glTF":   # only a binary glTF is kept
            (folder / "model.glb").write_bytes(blob)
            files["model"] = f"/generated/history/{hid}/model.glb"
    video = re.fullmatch(r"data:[\w/+.;=,-]*?;base64,(.+)", str(data.get("video") or ""), re.S)
    if video:
        blob = base64.b64decode(video.group(1))
        if blob[:4] == b"\x1a\x45\xdf\xa3":   # only a WebM (Matroska) film is kept
            (folder / "replay.webm").write_bytes(blob)
            files["replay"] = f"/generated/history/{hid}/replay.webm"
    marks = [{"t": float(m.get("t", 0)), "label": str(m.get("label", ""))[:160]} for m in (data.get("marks") or [])[:40] if isinstance(m, dict)]
    record = {**(data.get("record") or {}), "id": hid, "saved": now.isoformat(timespec="seconds"), "files": files, "marks": marks}
    (folder / "record.json").write_text(json.dumps(record, ensure_ascii=False, indent=1), encoding="utf-8")
    return record


def list_history() -> list:
    if not HISTORY.is_dir(): return []
    out = []
    for folder in sorted(HISTORY.iterdir(), reverse=True):   # newest first (the id starts with the date)
        try: out.append(json.loads((folder / "record.json").read_text(encoding="utf-8")))
        except (OSError, ValueError): continue
    return out


def find_blender() -> str | None:
    configured = os.environ.get("BLENDER_EXE")
    if configured and Path(configured).is_file(): return configured
    path = shutil.which("blender")
    if path: return path
    roots = [Path(os.environ.get("PROGRAMFILES", r"C:\Program Files")), Path(os.environ.get("LOCALAPPDATA", ""))]
    for root in roots:
        candidates = list((root / "Blender Foundation").glob("Blender */blender.exe"))
        candidates.sort(key=lambda item: tuple(int(n) for n in re.findall(r"\d+", item.parent.name)), reverse=True)
        for candidate in candidates:
            if candidate.is_file(): return str(candidate)
    return None


def call_blender_mcp(tool: str, arguments: dict) -> dict:
    """Use the stdio MCP client flow to call our Blender integration server."""
    messages = [
        {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"crossmodal-catalogue","version":"1.0.0"}}},
        {"jsonrpc":"2.0","method":"notifications/initialized"},
        {"jsonrpc":"2.0","id":2,"method":"tools/list"},
        {"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":tool,"arguments":arguments}},
    ]
    payload = "".join(json.dumps(message, ensure_ascii=False) + "\n" for message in messages)
    proc = subprocess.run([sys.executable, str(ROOT / "blender_mcp_server.py")], input=payload, capture_output=True, text=True, timeout=900)
    messages_out = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    listed = next((message for message in messages_out if message.get("id") == 2), None)
    if not listed or tool not in {entry.get("name") for entry in listed.get("result", {}).get("tools", [])}:
        raise RuntimeError("The Blender MCP tool was not listed by the local MCP server.")
    response = next((message for message in messages_out if message.get("id") == 3), None)
    if proc.returncode or not response:
        raise RuntimeError((proc.stderr or proc.stdout or "MCP Blender server did not respond")[-1400:])
    result = response.get("result", {})
    if result.get("isError"):
        raise RuntimeError(" ".join(part.get("text", "") for part in result.get("content", [])))
    return result.get("structuredContent") or json.loads(result.get("content", [{}])[0].get("text", "{}"))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_): pass

    def send_bytes(self, body: bytes, mime: str, status: int = 200):
        self.send_response(status); self.send_header("Content-Type", mime); self.send_header("Content-Length", str(len(body))); self.send_header("Cache-Control", "no-store"); self.end_headers(); self.wfile.write(body)

    def send_json(self, value, status=200): self.send_bytes(json.dumps(value, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", status)

    def send_file(self, file: Path, mime: str):
        """Stream a file in chunks, with Range (needed to seek in <video>) and ETag revalidation."""
        stat = file.stat(); size = stat.st_size
        etag = f'"{size:x}-{int(stat.st_mtime):x}"'
        if self.headers.get("If-None-Match") == etag and not self.headers.get("Range"):
            self.send_response(304); self.send_header("ETag", etag); self.end_headers(); return
        start, end, status = 0, size - 1, 200
        match = re.fullmatch(r"bytes=(\d*)-(\d*)", (self.headers.get("Range") or "").strip())
        if match and (match.group(1) or match.group(2)):
            if match.group(1):
                start = int(match.group(1)); end = min(int(match.group(2)) if match.group(2) else size - 1, size - 1)
            else:
                start = max(0, size - int(match.group(2)))
            if start >= size or start > end:
                self.send_response(416); self.send_header("Content-Range", f"bytes */{size}"); self.send_header("Content-Length", "0"); self.end_headers(); return
            status = 206
        length = max(0, end - start + 1)
        self.send_response(status)
        self.send_header("Content-Type", mime); self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes"); self.send_header("ETag", etag); self.send_header("Cache-Control", "no-cache")
        if mime == "image/svg+xml": self.send_header("Content-Security-Policy", "script-src 'none'")
        if status == 206: self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        with file.open("rb") as handle:
            handle.seek(start); remaining = length
            while remaining > 0:
                chunk = handle.read(min(256 * 1024, remaining))
                if not chunk: break
                try: self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError): return
                remaining -= len(chunk)

    def body_json(self): return json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0)) or 0) or b"{}")

    def safe_file(self, base: Path, relative: str) -> Path | None:
        target = (base / unquote(relative)).resolve()
        try: target.relative_to(base.resolve())
        except ValueError: return None
        return target if target.is_file() else None

    def do_GET(self):
        try: return self.handle_get()
        except (BrokenPipeError, ConnectionResetError): pass
        except ValueError as exc: self.send_json({"error":f"Bad request: {exc}"}, 400)
        except Exception as exc: self.send_json({"error":str(exc)}, 500)

    def handle_get(self):
        parsed = urlparse(self.path); path = parsed.path
        if path == "/": return self.send_bytes((ROOT / "interface.html").read_bytes(), "text/html; charset=utf-8")
        if path in STATIC_SCRIPTS: return self.send_bytes((ROOT / path.lstrip("/")).read_bytes(), "text/javascript; charset=utf-8")
        if path == "/api/summary": return self.send_json(CATALOG["meta"])
        if path == "/api/mcp": return self.send_json({"server":"Blender MCP","transport":"stdio","connected":True,"blender_available":bool(find_blender()),"tools":["render_glb_preview"]})
        if path == "/api/motion/status": return self.send_json(POSE_PIPELINE.status())
        if path == "/api/history": return self.send_json({"items": list_history()})
        if path == "/api/motion/catalog":
            rows=[]
            for record in MOTION_ROWS:
                item=BY_ID.get("motion:"+str(record.get("filename", "")))
                if not item: continue
                rows.append({**item,"source_id":int(record.get("id",0)),"matched_room":str(record.get("matched_room",record.get("room",""))),"signature":record.get("kinematic_signature",{})})
            return self.send_json({"items":rows})
        if path == "/api/ollama":
            try:
                with urlopen("http://127.0.0.1:11434/api/tags", timeout=1.4) as response: return self.send_json({"available":True,**json.loads(response.read())})
            except Exception: return self.send_json({"available":False,"models":[]})
        if path == "/api/catalog":
            qs = parse_qs(parsed.query); query = qs.get("q", [""])[0].strip().casefold(); modality = qs.get("modality", ["all"])[0]; room = qs.get("room", ["all"])[0]; sort = qs.get("sort", ["relevance"])[0]; limit = min(100, max(1, int(qs.get("limit", ["60"])[0]))); offset = max(0, int(qs.get("offset", ["0"])[0]))
            terms = query.split()
            matches = []
            for item in ITEMS:
                if item.get("legacy_room"): continue   # old whole-room GLBs are hidden from the archive
                if modality != "all" and item["modality"] != modality: continue
                if room != "all" and item["room"] != room: continue
                # every word has to appear somewhere, in any order ("chair living" finds living-room chairs)
                if terms and not all(term in SEARCH_TEXT[item["id"]] for term in terms): continue
                matches.append(item)
            if sort == "title":
                matches.sort(key=lambda item: item.get("title", "").casefold())
            elif sort == "room":
                matches.sort(key=lambda item: (item.get("room", ""), item.get("title", "").casefold()))
            elif terms:
                def relevance(item):
                    title = item.get("title", "").casefold()
                    tags = " ".join(item.get("tags", []) + item.get("objects", []) + item.get("search_terms", [])).casefold()
                    exact = 6 if title == query else 3 if title.startswith(query) else 0
                    return (-(exact + sum(4 for term in terms if term in title) + sum(1 for term in terms if term in tags)), item.get("title", "").casefold())
                matches.sort(key=relevance)
            page = []
            for item in matches[offset:offset+limit]:
                enriched = dict(item)
                related_ids = item.get("related_images", [])
                if item.get("linked_image"): related_ids = [item["linked_image"]]
                enriched["related_items"] = [BY_ID[related_id] for related_id in related_ids if related_id in BY_ID]
                enriched["furniture_items"] = [BY_ID[key] for key in item.get("furniture_objects", []) if key in BY_ID]
                page.append(enriched)
            return self.send_json({"total":len(matches),"items":page,"offset":offset,"limit":limit})
        if path.startswith("/asset/ikea/"):
            file = self.safe_file(DATA, path[len("/asset/ikea/"):])
            if not file: return self.send_error(404)
            mime = "model/gltf-binary" if file.suffix.lower()==".glb" else mimetypes.guess_type(file.name)[0] or "application/octet-stream"
            return self.send_file(file, mime)
        if path.startswith("/generated/"):
            file = self.safe_file(GENERATED, path[len("/generated/"):])
            if not file: return self.send_error(404)
            mime = "model/gltf-binary" if file.suffix.lower() == ".glb" else mimetypes.guess_type(file.name)[0] or "application/octet-stream"
            return self.send_file(file, mime)
        return self.send_error(404)

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            data = self.body_json()
            if path == "/api/motion/pose":
                image = str(data.get("image", "")).split(",")[-1]
                if not image: return self.send_json({"error":"No webcam frame was provided."},400)
                if POSE_PIPELINE.status()["model"] != "ready": return self.send_json(POSE_PIPELINE.status(),503)
                return self.send_json(POSE_PIPELINE.webcam_frame(base64.b64decode(image), precise=bool(data.get("precise"))))
            if path == "/api/motion/match":
                motion = BY_ID.get(str(data.get("motion_id", "")))
                if not motion or motion.get("modality") != "motion":
                    return self.send_json({"error":"Choose a matched motion from the motion catalogue."},400)
                images = [item for item in ITEMS if item["modality"] == "image" and item.get("path", "").startswith("Images_Valid/")]
                models = [item for item in ITEMS if item["modality"] == "3d"]
                model_by_image = {}
                for model_item in models:
                    linked_id = model_item.get("linked_image")
                    if linked_id:
                        model_by_image.setdefault(linked_id, []).append(model_item)
                pairable_images = [image for image in images if model_by_image.get(image["id"])]
                used_image_ids = {str(image_id) for image_id in (data.get("exclude_image_ids") or [])}
                motion_room = str(data.get("room_fallback") or motion.get("room", "")).upper()
                related = [BY_ID[key] for key in motion.get("related_images", []) if key in BY_ID and key not in used_image_ids and key in model_by_image and BY_ID[key].get("path", "").startswith("Images_Valid/")]
                related = [image for image in related if image["room"].upper() == motion_room] or related
                if not related:
                    related = [image for image in pairable_images if image["room"].upper() == motion_room and image["id"] not in used_image_ids]
                if not related:
                    related = [image for image in pairable_images if image["id"] not in used_image_ids]
                image = related[0] if related else None
                linked_models = model_by_image.get(image["id"], []) if image else []
                # the room model first (older pipeline), and every furniture object built from this photo
                model = next((m for m in linked_models if m.get("kind") != "object"), linked_models[0] if linked_models else None)
                objects = [m for m in linked_models if m.get("kind") == "object"]
                similarity = float(data.get("similarity", 0))
                distance = float(data.get("distance", 0))
                return self.send_json({"matches":[{"similarity":similarity,"distance":distance,"motion":motion,"image":image,"model":model,"objects":objects}],"kinematics":data.get("kinematics", {})})
            if path == "/api/render-connected-rooms":
                rooms = data.get("rooms") or []
                if not 1 <= len(rooms) <= 10:
                    return self.send_json({"error":"Choose between 1 and 10 matched rooms."}, 400)
                pairs = []
                for entry in rooms:
                    image = BY_ID.get(str(entry.get("image_id", "")))
                    model = BY_ID.get(str(entry.get("model_id", "")))
                    if not image or image["modality"] != "image" or not image.get("path", "").startswith("Images_Valid/"):
                        return self.send_json({"error":"Each room must use an image from Images_Valid."}, 400)
                    if not model or model["modality"] != "3d" or not model.get("path", "").startswith("Models_3D/"):
                        return self.send_json({"error":"Each room must use a Blender model from Models_3D."}, 400)
                    if model.get("linked_image") != image["id"]:
                        return self.send_json({"error":"The selected Blender model is not linked to this room image."}, 400)
                    pairs.append({"image":Path(image["path"]).name,"model":Path(model["path"]).name,"function":image.get("room","LIVING_ROOM"),"title":image.get("title",Path(image["path"]).stem),"objects":image.get("objects",[]),"room_module_index":image.get("room_module_index",0)})
                return self.send_json(call_blender_mcp("render_connected_rooms", {"rooms":pairs}))
            if path == "/api/render-model":
                item = BY_ID.get(data.get("id", ""))
                if not item or item["modality"] != "3d": return self.send_json({"error":"Choose a model from the catalogue."}, 400)
                return self.send_json(call_blender_mcp("render_glb_preview", {"model_path":Path(item["path"]).name}))
            if path == "/api/history":
                return self.send_json({"record": save_history(data)})
            if path == "/api/ai-render":
                # Local Stable Diffusion (ai_render_server.py must sit next to this file); heavy imports happen only on first use
                from ai_render_server import run_request
                return self.send_json(run_request(data))
            if path == "/api/agent":
                model = str(data.get("model", "")).strip(); prompt = str(data.get("prompt", "")).strip()
                if not model or not prompt: return self.send_json({"error":"Choose an installed Ollama model and enter a question."},400)
                context = data.get("context", [])[:8]
                system = "You are a concise research assistant for a design dataset about IKEA interiors, human motion and 3D furniture assets. Only use the provided catalogue context; say when it does not contain an answer. Reply in English."
                payload = json.dumps({"model":model,"stream":False,"messages":[{"role":"system","content":system},{"role":"user","content":f"Catalogue context:\n{json.dumps(context,ensure_ascii=False)}\n\nQuestion: {prompt}"}] }).encode("utf-8")
                req = Request("http://127.0.0.1:11434/api/chat",data=payload,headers={"Content-Type":"application/json"},method="POST")
                with urlopen(req,timeout=180) as response: result=json.loads(response.read())
                return self.send_json({"response":result.get("message",{}).get("content","")})
            return self.send_error(404)
        except Exception as exc: return self.send_json({"error":str(exc)}, 500)


    def do_DELETE(self):
        path = urlparse(self.path).path
        try:
            if path.startswith("/api/history/"):
                hid = path[len("/api/history/"):]
                if not HISTORY_ID.fullmatch(hid) or not (HISTORY / hid).is_dir(): return self.send_json({"error": "No such result."}, 404)
                shutil.rmtree(HISTORY / hid)
                return self.send_json({"deleted": hid})
            return self.send_error(404)
        except Exception as exc: return self.send_json({"error": str(exc)}, 500)


if __name__ == "__main__":
    print(f"Cross-modal catalogue ready at http://localhost:{PORT}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()

