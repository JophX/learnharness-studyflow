"""Local voice server for the study app: read aloud (Piper) and dictation (faster-whisper).

Started by the app (src/server/voice.ts) on first use, from the venv in <voice dir>/venv:

    python scripts/voice_server.py --dir <voice dir> --parent <pid>

It listens on 127.0.0.1 only, prints "PORT <n>" once ready, loads each model on first use,
and exits by itself when the app that started it is gone or after 15 idle minutes, so it
can never outlive the app as an orphan.

    GET  /health                    -> {"ok": true, "voices": [...], "whisper": "small"|null, "offline": true}

Offline by construction: an audit hook (PEP 578) refuses every name lookup and every connection
that is not to this computer, so the models can only be read from <voice dir> and nothing is sent
anywhere. /health reports the hook's own self-test as "offline".
    POST /tts  {"text","lang","rate"} -> audio/wav (16-bit mono)
    POST /stt?lang=sv|en|auto&allow=en,sv  <audio bytes, any format PyAV reads> -> {"text","lang","seconds"}
"""
from __future__ import annotations

import argparse
import ctypes
import io
import json
import os
import sys
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOOPBACK = {"127.0.0.1", "::1", "localhost"}


def _host(address) -> str:
    return str(address[0]) if isinstance(address, tuple) and address else str(address)


def _local(host) -> bool:
    if isinstance(host, bytes):
        host = host.decode("ascii", "replace")
    return host in (None, "") or str(host) in LOOPBACK or str(host).startswith("127.")


def _no_network(event: str, hook_args) -> None:
    """Refuse DNS and outbound connections to anything but this computer."""
    if event == "socket.getaddrinfo" and hook_args and not _local(hook_args[0]):
        raise OSError(f"network blocked in the voice server (lookup of {hook_args[0]})")
    if event == "socket.connect" and len(hook_args) >= 2 and not _local(_host(hook_args[1])):
        raise OSError(f"network blocked in the voice server (connect to {_host(hook_args[1])})")


def offline_selftest() -> bool:
    """True when a lookup of a public name is refused before it leaves the process."""
    import socket
    try:
        socket.getaddrinfo("huggingface.co", 443)
    except OSError as e:
        return "network blocked" in str(e)
    return False


sys.addaudithook(_no_network)
OFFLINE = offline_selftest()

IDLE_SECONDS = 15 * 60
MAX_TTS_CHARS = 4000
MAX_STT_BYTES = 40 * 1024 * 1024

args = None
last_used = time.time()
lock_tts = threading.Lock()
lock_stt = threading.Lock()
voices: dict[str, object] = {}
whisper = None
whisper_sv = None


def voice_files() -> dict[str, str]:
    """Piper voices on disk, by language: models/piper/<lang>_<REGION>-<name>-<quality>.onnx."""
    out: dict[str, str] = {}
    d = os.path.join(args.dir, "models", "piper")
    if not os.path.isdir(d):
        return out
    for f in sorted(os.listdir(d)):
        if f.endswith(".onnx") and os.path.exists(os.path.join(d, f + ".json")):
            out.setdefault(f.split("_")[0].lower(), os.path.join(d, f))
    return out


def whisper_dir() -> str | None:
    d = os.path.join(args.dir, "models", "whisper")
    if not os.path.isdir(d):
        return None
    for name in ("small", "base", "tiny"):
        p = os.path.join(d, name)
        if os.path.exists(os.path.join(p, "model.bin")):
            return p
    return None


def whisper_sv_dir() -> str | None:
    """KBLab's Swedish Whisper (kb-whisper, trained on 50,000 hours of Swedish; Apache-2.0), when
    installed: models/whisper/kb-small. FLEURS Swedish WER 7.3% against 20.6% for OpenAI's small.
    Here (5 Nov, the same Piper audio of 28 Swedish sentences, 364 words): 18.7% word errors against
    26.1% for OpenAI's small with the same beam, and 28.8% for the old setting (beam 1). It hears
    English as Swedish, so it only transcribes what was detected as Swedish."""
    d = os.path.join(args.dir, "models", "whisper")
    for name in ("kb-small", "kb-base"):
        p = os.path.join(d, name)
        if os.path.exists(os.path.join(p, "model.bin")):
            return p
    return None


def tts(text: str, lang: str, rate: float) -> bytes:
    from piper import PiperVoice, SynthesisConfig

    files = voice_files()
    path = files.get(lang) or files.get("en")
    if not path:
        raise RuntimeError("no Piper voice installed")
    with lock_tts:
        v = voices.get(path)
        if v is None:
            v = PiperVoice.load(path)
            voices[path] = v
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            # length_scale < 1 speaks faster; the app sends its reading speed.
            v.synthesize_wav(text, wf, syn_config=SynthesisConfig(length_scale=1.0 / max(0.5, min(2.5, rate))))
        return buf.getvalue()


def stt(audio: bytes, lang: str, allow: list[str], vocab: dict | None = None) -> dict:
    """lang "auto" detects the language, choosing only among `allow` when given: a bilingual
    student's Swedish must not be forced into English (Whisper then translates) nor guessed as
    Norwegian."""
    global whisper
    from faster_whisper import WhisperModel, decode_audio

    with lock_stt:
        if whisper is None:
            d = whisper_dir()
            if not d:
                raise RuntimeError("no Whisper model installed")
            whisper = WhisperModel(d, device="cpu", compute_type="int8", cpu_threads=max(1, (os.cpu_count() or 4) // 2))
        t0 = time.time()
        samples = decode_audio(io.BytesIO(audio), sampling_rate=16000)
        chosen = None if lang in ("", "auto") else lang
        if chosen is None and allow:
            _, _, probs = whisper.detect_language(samples, vad_filter=True, language_detection_segments=2)
            ranked = [(code, p) for code, p in probs if code in allow]
            if ranked:
                chosen = max(ranked, key=lambda x: x[1])[0]
        # The course's own terms as the initial prompt, in the language heard (detected first when
        # needed), and beam search. English course sentences, 5 Nov: 2.1% -> 1.0% word errors.
        terms = (vocab or {}).get(chosen or "") if chosen else None
        if terms is None and chosen is None and vocab:
            _, _, probs = whisper.detect_language(samples, vad_filter=True, language_detection_segments=2)
            chosen = probs[0][0] if probs else None
            terms = vocab.get(chosen or "")
        prompt = ", ".join(str(t) for t in terms[:40])[:600] + "." if terms else None
        model = whisper
        if chosen == "sv" and whisper_sv_dir():
            global whisper_sv
            if whisper_sv is None:
                whisper_sv = WhisperModel(whisper_sv_dir(), device="cpu", compute_type="int8", cpu_threads=max(1, (os.cpu_count() or 4) // 2))
            # The course terms made it worse (18.7% -> 21.4%) and cost 50% more time.
            model, prompt = whisper_sv, None
        segments, info = model.transcribe(
            samples,
            language=chosen,
            # Greedy (13 Nov, user feedback: "transcription takes a bit long"): 33 s of English course speech, PC busy with training,
            # beam 5 took 7.2 s at 1.7% word errors, beam 1 took 4.6 s at 0.8%. 6 or 10 threads made no difference.
            beam_size=1,
            vad_filter=True,
            condition_on_previous_text=False,
            initial_prompt=prompt,
        )
        text = " ".join(s.text.strip() for s in segments).strip()
        return {"text": text, "lang": info.language, "seconds": round(time.time() - t0, 2), "audio_seconds": round(info.duration, 2)}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):  # quiet
        pass

    def send_json(self, code: int, body: dict):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def body(self, limit: int) -> bytes:
        n = int(self.headers.get("content-length") or 0)
        if n > limit:
            raise ValueError("too large")
        return self.rfile.read(n)

    def do_GET(self):
        global last_used
        if self.path.startswith("/health"):
            last_used = time.time()
            wd = whisper_dir()
            return self.send_json(200, {"ok": True, "voices": sorted(voice_files().keys()), "whisper": os.path.basename(wd) if wd else None, "whisper_sv": os.path.basename(whisper_sv_dir() or "") or None, "offline": OFFLINE})
        self.send_json(404, {"error": "not found"})

    def do_POST(self):
        global last_used
        last_used = time.time()
        try:
            if self.path.startswith("/tts"):
                req = json.loads(self.body(64 * 1024) or b"{}")
                text = str(req.get("text", ""))[:MAX_TTS_CHARS].strip()
                if not text:
                    return self.send_json(400, {"error": "no text"})
                wav = tts(text, str(req.get("lang", "en"))[:2].lower(), float(req.get("rate", 1.0)))
                self.send_response(200)
                self.send_header("content-type", "audio/wav")
                self.send_header("content-length", str(len(wav)))
                self.end_headers()
                self.wfile.write(wav)
                return
            if self.path.startswith("/stt"):
                from urllib.parse import parse_qs, urlparse

                q = parse_qs(urlparse(self.path).query)
                lang = (q.get("lang") or ["auto"])[0][:4].lower()
                allow = [a.strip().lower()[:3] for a in (q.get("allow") or [""])[0].split(",") if a.strip()]
                try:
                    vocab = json.loads((q.get("vocab") or ["{}"])[0])
                    vocab = {str(k)[:3]: [str(t)[:80] for t in v][:40] for k, v in vocab.items() if isinstance(v, list)} if isinstance(vocab, dict) else {}
                except ValueError:
                    vocab = {}
                audio = self.body(MAX_STT_BYTES)
                if len(audio) < 100:
                    return self.send_json(400, {"error": "no audio"})
                return self.send_json(200, stt(audio, lang, allow, vocab))
            self.send_json(404, {"error": "not found"})
        except Exception as e:  # report, keep serving
            self.send_json(500, {"error": f"{type(e).__name__}: {e}"})
        finally:
            last_used = time.time()


def parent_alive(pid: int) -> bool:
    if pid <= 0:
        return True
    if os.name == "nt":
        k = ctypes.windll.kernel32
        h = k.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return False
        code = ctypes.c_ulong()
        ok = k.GetExitCodeProcess(h, ctypes.byref(code))
        k.CloseHandle(h)
        return bool(ok) and code.value == 259  # STILL_ACTIVE
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def watchdog(server: ThreadingHTTPServer):
    while True:
        time.sleep(3)
        if not parent_alive(args.parent) or time.time() - last_used > IDLE_SECONDS:
            server.shutdown()
            return


def main():
    global args
    p = argparse.ArgumentParser()
    p.add_argument("--dir", required=True)
    p.add_argument("--parent", type=int, default=0)
    p.add_argument("--port", type=int, default=0)
    args = p.parse_args()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    threading.Thread(target=watchdog, args=(server,), daemon=True).start()
    print(f"PORT {server.server_address[1]}", flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()
    sys.exit(0)


if __name__ == "__main__":
    main()
