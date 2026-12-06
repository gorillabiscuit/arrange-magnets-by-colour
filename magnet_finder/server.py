# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "transformers>=5",
#   "torch",
#   "torchvision",
#   "accelerate",
#   "pillow",
#   "numpy",
#   "opencv-python-headless",
# ]
# ///
"""A small web service on this Mac that finds the magnets in a door picture.

The magnet page sends the flattened door picture as PNG to POST /find-magnets and gets back
{"magnets": [{"box": [x, y, width, height], "outline": [[x, y], ...]}, ...], "seconds": ...},
in the picture's own pixels. Nothing leaves the Mac. GET /health says whether the model is loaded.
"""

import io
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).parent))
from find_magnets import SegmentAnything  # noqa: E402

PORT = 5198
model: SegmentAnything | None = None
one_picture_at_a_time = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/health":
            return self.reply(404, {"error": "unknown address"})
        self.reply(200, {"ready": model is not None, "device": model.device if model else None})

    def do_POST(self):
        if self.path != "/find-magnets":
            return self.reply(404, {"error": "unknown address"})
        if model is None:
            return self.reply(503, {"error": "The magnet finder is still loading its model. Try again in a few seconds."})
        try:
            picture = Image.open(io.BytesIO(self.rfile.read(int(self.headers["Content-Length"])))).convert("RGB")
            with one_picture_at_a_time:
                started = time.time()
                magnets = model.find_magnets(picture)
        except Exception as problem:  # reported to the page and printed here; never swallowed
            print(f"Finding magnets failed: {problem!r}", file=sys.stderr, flush=True)
            return self.reply(500, {"error": f"{type(problem).__name__}: {problem}"})
        self.reply(200, {"magnets": magnets, "seconds": round(time.time() - started, 1)})

    def reply(self, status: int, body: dict):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format, *args):
        pass


def load_model():
    global model
    model = SegmentAnything()
    print(f"Magnet finder ready on port {PORT} (running on {model.device}).", flush=True)


if __name__ == "__main__":
    threading.Thread(target=load_model, daemon=True).start()
    print(f"Magnet finder starting on port {PORT}, loading Segment Anything…", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
