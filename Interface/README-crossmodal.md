# Objects in Motion

An English-language, local research interface for three modalities in `ikea/`:

- **Image scenes:** YOLOv8 object detections and room labels from `yolo_object_analysis.json`.
- **Human motion:** 49 action clips, tags, detected objects and pose signatures from `motion_catalog.json`.
- **3D furniture:** 482 GLB assets from `Models_3D/`.

`build_catalog.py` is an original project script. It creates `generated/catalog_index.json`, connects records with shared room and object vocabulary, and translates each pose signature into a 96-point drawing-machine path. The browser searches this generated index across all three modalities.

The **Live pose → video skeleton → image → 3D** panel runs YOLO pose detection on webcam frames locally. Its live frame log shows a skeleton thumbnail and keypoint, hand-span, velocity, symmetry and hand-zone measurements; **Download log** exports the frame sequence as JSON. Set the number of rooms, then each five-second capture becomes one room result. `motion_pose.py` samples the 49 source videos into skeleton tracks, then compares each captured sequence to those clips with dynamic time warping. Every room links the closest action clip to a YOLO-analysed scene image and a GLB model; the model can be rendered with Blender through MCP. YOLO pose results use the 17 COCO body keypoints exposed by Ultralytics' pose API.

The first launch builds a video skeleton cache in the background. Webcam capture becomes available after the pose model loads; sequence matching becomes available once the source videos have been analysed. If `yolov8n-pose.pt` is not in the project folder, Ultralytics attempts to download it on first use.

## Start from Jupyter

Run this cell. It starts the local interface using the notebook's Python environment and opens the browser when the catalogue server is ready:

```python
from pathlib import Path
import os
import subprocess
import sys
import time
import urllib.request
import webbrowser

project = Path(r"C:\Users\yiche\Desktop\coding\interface design")
port = 8767  # Use a fresh port so a stale 8766 server cannot serve old API routes.

# Restart this interface's server so the latest routes and scripts are loaded.
if "catalog_server" in globals() and catalog_server.poll() is None:
    catalog_server.terminate()
    catalog_server.wait(timeout=5)

env = os.environ.copy()
env["CATALOG_PORT"] = str(port)
catalog_server = subprocess.Popen(
    [sys.executable, str(project / "catalog_server.py")],
    cwd=project,
    env=env,
)

url = f"http://127.0.0.1:{port}"
for attempt in range(90):
    try:
        with urllib.request.urlopen(url, timeout=1):
            break
    except Exception:
        if catalog_server.poll() is not None:
            raise RuntimeError("Catalogue server stopped. Check the notebook output for its error.")
        time.sleep(1)
else:
    raise TimeoutError("Catalogue server did not become ready within 90 seconds.")

webbrowser.open(url)
print(f"Objects in Motion is open at {url}")
```

## Local agent (optional)

Install [Ollama for Windows](https://ollama.com/download), then in PowerShell pull a small local model such as `qwen2.5:3b` and start Ollama:

```powershell
ollama pull qwen2.5:3b
ollama serve
```

The Local research agent panel uses Ollama's local API at `127.0.0.1:11434`. It sends the question and a small selection of catalogue metadata to the local Ollama process.

## Blender over MCP

`catalog_server.py` launches `blender_mcp_server.py` as an MCP stdio server when a 3D item is rendered. The `render_connected_rooms` tool starts from the project's `Room.blend` and selects the room modules linked to the chosen `Images_Valid` records. It places module centers 5.4 units apart in a straight chain, preserving their original scale and floor elevation. Each subsequent room receives a doorway cut through its existing left wall, aligned to the preceding room's existing right-side opening. The matched `Models_3D` GLB is included in each selected room. The bottom of the interface provides a mouse and touch orbit viewer for the combined GLB, plus PNG, GLB, and `.blend` downloads. Install Blender 4.x or later and, if needed, set `BLENDER_EXE` in the notebook environment before starting `catalog_server.py`:

```python
os.environ["BLENDER_EXE"] = r"C:\Program Files\Blender Foundation\Blender 4.5\blender.exe"
```

If Blender or Ollama is unavailable, catalogue search and the image / motion viewers still work; their status appears in the header.

