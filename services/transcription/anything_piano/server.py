"""API HTTP del servicio de transcripcion.

    python -m anything_piano.server --port 8765

Tres rutas:

    GET  /health                 estado y modelo cargado
    POST /transcribe             cuerpo = audio crudo (mp3, wav, m4a...)
    POST /transcribe-link        cuerpo = {"source": "https://..."}

Esta escrito sobre `http.server` de la biblioteca estandar, sin framework. No es
purismo: el servicio real de Anything Piano corre detras de una cola de trabajos,
porque transcribir una cancion lleva del orden de un minuto y ninguna peticion
HTTP debe esperar tanto. Lo que hay aqui es la *forma* de esa API -- las rutas,
el contrato y los codigos de error -- de modo que el cliente se pueda desarrollar
contra algo real, y meter una dependencia de framework para eso seria pedirle a
quien clone el repositorio que instale cosas que no necesita.

Lo que si esta modelado es el caracter asincrono del original: una transcripcion
larga se pide con `Prefer: respond-async` y devuelve 202 con un identificador de
trabajo que se consulta en `/jobs/<id>`.
"""

from __future__ import annotations

import argparse
import json
import threading
import uuid
from dataclasses import dataclass, field
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Any

from .ingest import IngestError, resolve
from .transcribe import TranscriptionConfig, transcribe

#: Tope del cuerpo de una peticion. Una cancion de cinco minutos en mp3 a 320
#: kbps ronda los 12 MB; 64 MB deja sitio para wav sin invitar a subir un disco
#: entero.
MAX_BODY_BYTES = 64 * 1024 * 1024


@dataclass
class Job:
    """Un trabajo de transcripcion en curso o terminado."""

    id: str
    state: str = "pending"  # pending | done | failed
    result: dict[str, Any] | None = None
    error: str | None = None


@dataclass
class JobStore:
    """Registro de trabajos en memoria.

    En memoria a proposito y dicho aqui: al reiniciar el proceso se pierden. El
    servicio real los guarda en una base de datos junto al audio de origen, para
    poder rehacer la musicalizacion sin volver a pasar el modelo.
    """

    jobs: dict[str, Job] = field(default_factory=dict)
    lock: threading.Lock = field(default_factory=threading.Lock)

    def create(self) -> Job:
        job = Job(id=uuid.uuid4().hex)
        with self.lock:
            self.jobs[job.id] = job
        return job

    def get(self, job_id: str) -> Job | None:
        with self.lock:
            return self.jobs.get(job_id)


def _transcribe_bytes(payload: bytes, config: TranscriptionConfig) -> dict[str, Any]:
    """Escribe el cuerpo a un temporal y lo transcribe.

    Pasa por disco porque los decodificadores de mp3 y m4a esperan un archivo, y
    porque el formato se reconoce por su cabecera, no por la extension: por eso
    el sufijo del temporal no importa.
    """
    with NamedTemporaryFile(suffix=".audio", delete=True) as handle:
        handle.write(payload)
        handle.flush()
        result = transcribe(Path(handle.name), config=config)
    return result.to_dict()


class Handler(BaseHTTPRequestHandler):
    server_version = "AnythingPianoTranscription/0.1"
    store: JobStore
    config: TranscriptionConfig

    # -- utilidades ------------------------------------------------------

    def _send(self, status: HTTPStatus, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self) -> bytes:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            raise ValueError("el cuerpo de la peticion esta vacio")
        if length > MAX_BODY_BYTES:
            raise ValueError(f"el cuerpo supera el maximo de {MAX_BODY_BYTES // (1024 * 1024)} MB")
        return self.rfile.read(length)

    def log_message(self, fmt: str, *args: Any) -> None:  # pragma: no cover
        print(f"[transcripcion] {fmt % args}")

    # -- rutas -----------------------------------------------------------

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/health":
            self._send(HTTPStatus.OK, {"status": "ok", "model": "spectral-baseline-1.0"})
            return
        if self.path.startswith("/jobs/"):
            job = self.store.get(self.path.removeprefix("/jobs/"))
            if job is None:
                self._send(HTTPStatus.NOT_FOUND, {"error": "no existe ese trabajo"})
                return
            payload: dict[str, Any] = {"id": job.id, "state": job.state}
            if job.result is not None:
                payload["result"] = job.result
            if job.error is not None:
                payload["error"] = job.error
            self._send(HTTPStatus.OK, payload)
            return
        self._send(HTTPStatus.NOT_FOUND, {"error": "ruta desconocida"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path not in ("/transcribe", "/transcribe-link"):
            self._send(HTTPStatus.NOT_FOUND, {"error": "ruta desconocida"})
            return

        try:
            body = self._read_body()
        except ValueError as exc:
            self._send(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if self.path == "/transcribe-link":
            try:
                locator = json.loads(body)["source"]
            except (json.JSONDecodeError, KeyError, TypeError):
                self._send(HTTPStatus.BAD_REQUEST, {"error": 'se esperaba {"source": "..."}'})
                return
            work = lambda: _transcribe_link(locator, self.config)  # noqa: E731
        else:
            work = lambda: _transcribe_bytes(body, self.config)  # noqa: E731

        if (self.headers.get("Prefer") or "").strip() == "respond-async":
            job = self.store.create()
            threading.Thread(target=_run_job, args=(job, work), daemon=True).start()
            self._send(HTTPStatus.ACCEPTED, {"id": job.id, "state": job.state})
            return

        try:
            self._send(HTTPStatus.OK, work())
        except IngestError as exc:
            self._send(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except Exception as exc:  # pragma: no cover
            self._send(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})


def _transcribe_link(locator: str, config: TranscriptionConfig) -> dict[str, Any]:
    signal, source = resolve(locator)
    result = transcribe(signal, sample_rate=22050, config=config)
    payload = result.to_dict()
    payload["sourceKind"] = source.kind.value
    return payload


def _run_job(job: Job, work: Any) -> None:
    try:
        job.result = work()
        job.state = "done"
    except Exception as exc:
        job.error = str(exc)
        job.state = "failed"


def serve(port: int = 8765, host: str = "127.0.0.1") -> ThreadingHTTPServer:
    """Levanta el servidor y lo devuelve sin bloquear."""
    handler = type("BoundHandler", (Handler,), {"store": JobStore(), "config": TranscriptionConfig()})
    return ThreadingHTTPServer((host, port), handler)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="anything-piano-server")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args(argv)

    httpd = serve(args.port, args.host)
    print(f"escuchando en http://{args.host}:{args.port}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nparado")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
