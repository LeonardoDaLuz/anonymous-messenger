"""Serviço interno de transcrição (faster-whisper, CPU, int8).

Recebe o áudio cru no corpo de POST /transcribe e devolve {"text", "language", "duration"}.
O áudio é decodificado direto da memória: nada é gravado em disco nem registrado em log.
Só o backend alcança este serviço (rede interna do compose, sem porta publicada).
"""
import io
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from faster_whisper import WhisperModel

MODEL = os.environ.get("WHISPER_MODEL", "small")
MODEL_MAX = os.environ.get("WHISPER_MODEL_MAX", "medium")  # modelo do nível "máximo" (precisa estar baixado na imagem)
LANGUAGE = os.environ.get("WHISPER_LANGUAGE") or None  # None = detecta o idioma sozinho
BEAM_SIZE = int(os.environ.get("WHISPER_BEAM_SIZE", "1"))  # 1 = guloso, o mais rápido na CPU
THREADS = int(os.environ.get("WHISPER_THREADS", os.cpu_count() or 4))
MAX_BYTES = int(os.environ.get("MAX_AUDIO_BYTES", 8 * 1024 * 1024))

# Níveis de reconhecimento (o cliente escolhe por conversa): mais preciso = mais lento.
#   normal : modelo padrão, busca gulosa (o mais rápido)
#   alto   : mesmo modelo, busca em feixe (beam 5) e melhores candidatas: mais fiel, um pouco mais lento
#   maximo : modelo maior (medium) com beam 5: o mais preciso, bem mais lento na CPU
LEVELS = {
    "normal": {"model": MODEL, "beam": BEAM_SIZE, "best_of": 1},
    "alto": {"model": MODEL, "beam": 5, "best_of": 5},
    "maximo": {"model": MODEL_MAX, "beam": 5, "best_of": 5},
}
models = {}
models_lock = threading.Lock()


def get_model(name):
    """Carrega o modelo na primeira vez que for preciso e o mantém (o do nível "normal" já sobe no início)."""
    with models_lock:
        if name not in models:
            models[name] = WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=THREADS)
        return models[name]


get_model(MODEL)
cpu = threading.Semaphore(1)  # uma transcrição por vez; as outras esperam na fila


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.reply(200 if self.path == "/health" else 404, {"model": MODEL})

    def do_POST(self):
        path, _, query = self.path.partition("?")
        if path != "/transcribe":
            return self.reply(404, {"error": "not found"})
        level = next((p.split("=", 1)[1] for p in query.split("&") if p.startswith("level=")), "normal")
        cfg = LEVELS.get(level)
        if cfg is None:
            return self.reply(400, {"error": "invalid level"})
        size = int(self.headers.get("Content-Length") or 0)
        if size <= 0 or size > MAX_BYTES:
            return self.reply(413, {"error": "invalid size"})
        audio = io.BytesIO(self.rfile.read(size))
        try:
            with cpu:
                segments, info = get_model(cfg["model"]).transcribe(
                    audio,
                    language=LANGUAGE,
                    beam_size=cfg["beam"],
                    best_of=cfg["best_of"],
                    vad_filter=True,  # ignora silêncio: evita o Whisper "alucinar" texto
                    condition_on_previous_text=False,
                )
                segs = [s for s in segments if s.text.strip()]
                text = " ".join(s.text.strip() for s in segs).strip()
                parts = [[round(s.start, 2), round(s.end, 2), s.text.strip()] for s in segs]
        except Exception:
            return self.reply(400, {"error": "invalid audio"})
        self.reply(200, {"text": text, "segments": parts, "language": info.language, "duration": info.duration})

    def log_message(self, *args):  # sem logs de requisição
        pass


if __name__ == "__main__":
    print(f"transcriber ready: model={MODEL} max={MODEL_MAX} threads={THREADS}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", 9000), Handler).serve_forever()
