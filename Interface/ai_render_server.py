"""本機 AI 渲染伺服器:把房間的等角縮圖,用 Stable Diffusion 圖生圖變成可愛粉彩風格。
網頁(catalog_app.js 的 AI RENDER 區塊)會呼叫它。
兩種用法:① 放在 catalog_server.py 旁邊,用我提供的 catalog_server.py(多了 /api/ai-render),不用另外開視窗;
② 單獨執行 python ai_render_server.py(埠 8765),並在網頁設定 window.AI_RENDER_URL="http://127.0.0.1:8765"。

安裝(一次):
    pip install torch torchvision --index-url https://download.pytorch.org/whl/cu121
    pip install diffusers transformers accelerate safetensors pillow
啟動:
    python ai_render_server.py
第一次會下載約 2–4 GB 模型。RTX 3050 4GB 會自動使用 CPU offload,一張約 30–90 秒。"""
import base64, hashlib, io, json, os, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from PIL import Image

PORT = int(os.environ.get("AI_RENDER_PORT", "8765"))
MODEL_ID = os.environ.get("AI_RENDER_MODEL", "stable-diffusion-v1-5/stable-diffusion-v1-5")
OUT_DIR = Path(__file__).with_name("AI_Renders")
SIZE = 512                 # 4GB 顯卡請維持 512
STEPS = 25
GUIDANCE = 7.0
NEGATIVE = ("dark, gloomy, harsh shadows, realistic photo, text, watermark, logo, blurry, deformed, "
            "messy, extra walls, broken geometry, people")

_pipe = None
_lock = threading.Lock()


def get_pipe():
    global _pipe
    if _pipe is not None:
        return _pipe
    try:
        import torch
        from diffusers import StableDiffusionImg2ImgPipeline
    except ImportError as exc:
        raise RuntimeError("AI render needs: pip install torch diffusers transformers accelerate safetensors  (" + str(exc) + ")")
    cuda = torch.cuda.is_available()
    print(f"[AI] loading {MODEL_ID} ({'GPU' if cuda else 'CPU — will be slow'}) ...", flush=True)
    pipe = StableDiffusionImg2ImgPipeline.from_pretrained(
        MODEL_ID, torch_dtype=torch.float16 if cuda else torch.float32,
        safety_checker=None, requires_safety_checker=False)
    if cuda:
        try:
            pipe.enable_model_cpu_offload()      # keeps VRAM under ~3GB
        except Exception as exc:
            print("[AI] cpu offload unavailable, using plain .to('cuda'):", exc)
            pipe.to("cuda")
    pipe.enable_attention_slicing()
    try:
        pipe.enable_vae_slicing()
    except Exception:
        pass
    _pipe = pipe
    print("[AI] model ready", flush=True)
    return pipe


def generate(image, prompt, strength, seed):
    """image: PIL RGB -> PIL RGB. Replace this function to test without a GPU."""
    import torch
    pipe = get_pipe()
    gen = torch.Generator("cuda" if torch.cuda.is_available() else "cpu").manual_seed(int(seed))
    return pipe(prompt=prompt, image=image, negative_prompt=NEGATIVE, strength=strength,
                guidance_scale=GUIDANCE, num_inference_steps=STEPS, generator=gen).images[0]


def data_url(img):
    buf = io.BytesIO(); img.save(buf, "PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def run_request(body):
    raw = body["image"].split(",", 1)[-1]
    w, h = int(body.get("width") or SIZE), int(body.get("height") or SIZE)
    w, h = max(256, min(704, w // 8 * 8)), max(256, min(704, h // 8 * 8))
    while w * h > 640 * 512:                      # keep memory use safe on a 4GB card
        w, h = max(256, (w * 9 // 10) // 8 * 8), max(256, (h * 9 // 10) // 8 * 8)
    img = Image.open(io.BytesIO(base64.b64decode(raw))).convert("RGB").resize((w, h), Image.LANCZOS)
    prompt = str(body.get("prompt") or "cute pastel isometric miniature room diorama").strip()[:600]
    strength = min(0.8, max(0.2, float(body.get("strength", 0.45))))
    seed = int(body.get("seed", 7))
    key = hashlib.sha1(raw.encode() + f"|{prompt}|{strength:.2f}|{seed}|{w}x{h}|{MODEL_ID}".encode()).hexdigest()[:16]
    OUT_DIR.mkdir(exist_ok=True)
    cached = OUT_DIR / f"{key}.png"
    if cached.exists():
        return {"image": data_url(Image.open(cached).convert("RGB")), "cached": True, "seconds": 0}
    t0 = time.time()
    with _lock:                              # one render at a time (GPU memory)
        out = generate(img, prompt, strength, seed)
    out.save(cached)
    return {"image": data_url(out), "cached": False, "seconds": round(time.time() - t0, 1), "file": cached.name}


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, payload):
        data = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self._send(204, {})

    def do_GET(self):
        if self.path.startswith("/health"):
            self._send(200, {"ok": True, "model": MODEL_ID, "loaded": _pipe is not None})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if not self.path.startswith("/ai-render"):
            return self._send(404, {"error": "not found"})
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            self._send(200, run_request(body))
        except Exception as exc:
            msg = str(exc)
            if "out of memory" in msg.lower():
                msg = "GPU out of memory — close Blender/other GPU apps and try again."
            print("[AI] error:", exc, flush=True)
            self._send(500, {"error": msg})

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    print(f"AI render server on http://127.0.0.1:{PORT}  (model loads on the first request)")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
