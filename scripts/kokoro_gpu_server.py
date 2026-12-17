"""Kokoro-82M model runner on the GPU (CUDA), for the study app's read-aloud.

Started by src/server/kokoro.ts when data/voice/venv-gpu exists:

    python scripts/kokoro_gpu_server.py --model <model.onnx> --parent <pid> [--vram-mb 1024]

Only the neural network runs here: the app (kokoro-js) does the text -> phonemes -> token ids step and the
WAV encoding; this process takes the token ids + voice style and returns the raw waveform. Listens on
127.0.0.1 only and prints "PORT <n>" once the model is loaded AND has run once on the GPU (so a driver or
CUDA problem is a start-up failure the app answers by using the CPU, never a failure mid-sentence).
Exits when the app is gone or after 6 idle minutes, so it cannot outlive it. VRAM is capped (--vram-mb).

    POST /run   body: int32 N | int64[N] ids | float32[256] style | float32 speed   -> float32 waveform
    GET  /health
"""
from __future__ import annotations

import argparse
import ctypes
import os
import struct
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np

IDLE_S = 6 * 60
last = time.time()


def parent_alive(pid: int) -> bool:
    if os.name != "nt":
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False
    h = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
    if not h:
        return False
    code = ctypes.c_ulong()
    ctypes.windll.kernel32.GetExitCodeProcess(h, ctypes.byref(code))
    ctypes.windll.kernel32.CloseHandle(h)
    return code.value == 259


def main() -> None:
    global last
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--parent", type=int, required=True)
    ap.add_argument("--vram-mb", type=int, default=1024)
    a = ap.parse_args()

    import onnxruntime as ort

    ort.preload_dlls()  # CUDA/cuDNN from the nvidia-* wheels in this venv
    so = ort.SessionOptions()
    so.log_severity_level = 3
    cuda = ("CUDAExecutionProvider", {
        "gpu_mem_limit": a.vram_mb * 1024 * 1024,
        "arena_extend_strategy": "kSameAsRequested",
        "cudnn_conv_algo_search": "HEURISTIC",
    })
    sess = ort.InferenceSession(a.model, so, providers=[cuda])
    if "CUDAExecutionProvider" not in sess.get_providers():
        raise SystemExit("CUDA provider not active: " + ",".join(sess.get_providers()))
    lock = threading.Lock()

    def run(ids: np.ndarray, style: np.ndarray, speed: np.ndarray) -> np.ndarray:
        with lock:
            return sess.run(None, {"input_ids": ids, "style": style, "speed": speed})[0]

    # prove it runs on the GPU before announcing the port
    run(np.arange(1, 31, dtype=np.int64)[None, :], np.full((1, 256), 0.1, np.float32), np.ones(1, np.float32))

    class H(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"ok":true,"provider":"cuda"}')

        def do_POST(self):
            global last
            last = time.time()
            try:
                body = self.rfile.read(int(self.headers.get("content-length", 0)))
                n = struct.unpack_from("<i", body, 0)[0]
                ids = np.frombuffer(body, np.int64, n, 4).reshape(1, n)
                off = 4 + 8 * n
                style = np.frombuffer(body, np.float32, 256, off).reshape(1, 256)
                speed = np.frombuffer(body, np.float32, 1, off + 1024)
                out = np.ascontiguousarray(run(ids, style, speed), dtype=np.float32).tobytes()
                self.send_response(200)
                self.send_header("content-type", "application/octet-stream")
                self.send_header("content-length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)
            except Exception as e:  # noqa: BLE001
                msg = str(e).encode()[:500]
                self.send_response(500)
                self.send_header("content-length", str(len(msg)))
                self.end_headers()
                self.wfile.write(msg)
            last = time.time()

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)

    def watch():
        while True:
            time.sleep(3)
            if not parent_alive(a.parent) or time.time() - last > IDLE_S:
                os._exit(0)

    threading.Thread(target=watch, daemon=True).start()
    print(f"PORT {srv.server_address[1]}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
