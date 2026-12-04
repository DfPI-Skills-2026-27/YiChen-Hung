"""Jupyter-friendly launcher for blender_furniture.py.

In a notebook cell:
    from make_furniture import run
    run(limit=10)                       # try ten pieces first
    run()                               # then everything (existing files are skipped)
    run(labels="couch,cabinet")         # only some furniture types
Then rebuild the catalogue (python build_catalog.py, or restart catalog_server.py).
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def find_blender() -> str | None:
    configured = os.environ.get("BLENDER_EXE")
    if configured and Path(configured).is_file():
        return configured
    path = shutil.which("blender")
    if path:
        return path
    for root in [Path(os.environ.get("PROGRAMFILES", r"C:\Program Files")), Path(os.environ.get("LOCALAPPDATA", ""))]:
        found = sorted((root / "Blender Foundation").glob("Blender */blender.exe"),
                       key=lambda p: tuple(int(n) for n in re.findall(r"\d+", p.parent.name)), reverse=True)
        if found:
            return str(found[0])
    return None


def run(limit: int = 0, min_conf: float = 0.45, per_image: int = 4, labels: str = "", rebuild: bool = False) -> int:
    blender = find_blender()
    if not blender:
        raise FileNotFoundError("Blender was not found. Set BLENDER_EXE to the full path of blender.exe.")
    cmd = [blender, "--background", "--factory-startup", "--python", str(ROOT / "blender_furniture.py"), "--",
           "--limit", str(limit), "--min-conf", str(min_conf), "--per-image", str(per_image)]
    if labels:
        cmd += ["--labels", labels]
    if rebuild:
        cmd.append("--rebuild")
    print("Running:", " ".join(f'"{c}"' if " " in c else c for c in cmd), flush=True)
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
    for line in proc.stdout:
        # show only our own progress lines, not Blender's start-up noise
        if line.startswith(("[", "DONE", "FAILED", "Traceback", "  File", "Error")):
            print(line.rstrip(), flush=True)
    return proc.wait()


if __name__ == "__main__":
    import sys
    run(limit=int(sys.argv[1]) if len(sys.argv) > 1 else 0)
