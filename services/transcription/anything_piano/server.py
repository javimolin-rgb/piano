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
import hmac
import json
import os
import threading
import uuid
from dataclasses import dataclass, field
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse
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
    #: Que esta haciendo ahora mismo, en palabras que el cliente ensena tal
    #: cual. Sin esto, la pantalla pone "Transcribiendo" y no se mueve en
    #: varios minutos, que es indistinguible de algo colgado.
    stage: str = "En cola"
    #: Fraccion hecha de la etapa, de 0 a 1.
    progress: float = 0.0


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


def _transcribe_bytes(
    payload: bytes,
    config: TranscriptionConfig,
    job: Job | None = None,
) -> dict[str, Any]:
    """Escribe el cuerpo a un temporal y lo transcribe.

    Pasa por disco porque los decodificadores de mp3 y m4a esperan un archivo, y
    porque el formato se reconoce por su cabecera, no por la extension: por eso
    el sufijo del temporal no importa.
    """
    with NamedTemporaryFile(suffix=".audio", delete=True) as handle:
        handle.write(payload)
        handle.flush()
        result = transcribe(Path(handle.name), config=config, progress=_avisar(job, "Analizando"))
    return result.to_dict()


def _avisar(job: Job | None, etapa: str):
    """Devuelve la funcion con la que el motor cuenta por donde va."""
    if job is None:
        return None

    def anotar(fraccion: float) -> None:
        job.stage = etapa
        job.progress = fraccion

    return anotar


def _token_ok(presentado: str | None, esperado: str) -> bool:
    """Compara la llave sin filtrar por donde falla.

    `hmac.compare_digest` tarda lo mismo acierte o no. Con `==`, el tiempo de
    respuesta delata cuantos caracteres iniciales son correctos, y una llave se
    adivina letra a letra.
    """
    if not esperado:
        return True
    if not presentado:
        return False
    return hmac.compare_digest(presentado, esperado)


def _is_local_host(host: str) -> bool:
    """Decide si una direccion de escucha solo alcanza a este ordenador."""
    return host.strip().lower().strip("[]") in ("localhost", "127.0.0.1", "::1")


def _is_local_origin(origin: str) -> bool:
    """Decide si un origen es una pagina abierta en este mismo ordenador.

    La app corre en un puerto (5173 en desarrollo, otro en una vista previa o en
    un servidor estatico cualquiera) y el servicio en otro, asi que para el
    navegador son **origenes distintos** y bloquea las llamadas salvo que el
    servicio diga que las admite. Sin eso, la app nunca ha podido hablar con el
    servicio desde un navegador: funcionaba desde `curl` y desde la linea de
    ordenes, que es justo donde se probo.

    Que se admita cualquier origen seria otra cosa. Este servicio escucha en
    127.0.0.1, pero eso no lo esconde: **cualquier pagina web** que el usuario
    tenga abierta puede llamar a 127.0.0.1. Con `*`, una pagina cualquiera
    podria hacer que el ordenador del usuario descargue y transcodifique lo que
    ella diga. Por eso solo se admiten origenes locales, que son paginas suyas.
    """
    host = (urlparse(origin).hostname or "").lower()
    return host in ("localhost", "127.0.0.1", "::1", "[::1]")


class Handler(BaseHTTPRequestHandler):
    server_version = "AnythingPianoTranscription/0.1"
    store: JobStore
    config: TranscriptionConfig
    #: Origenes admitidos ademas de los locales. Vacio por defecto.
    extra_origins: tuple[str, ...] = ()
    #: Llave compartida. Vacia = sin llave, que solo vale escuchando en
    #: 127.0.0.1. Ver `serve`.
    token: str = ""

    # -- utilidades ------------------------------------------------------

    def _allowed_origin(self) -> str | None:
        """El origen de la peticion, si se le admite; `None` si no."""
        origin = (self.headers.get("Origin") or "").strip()
        if not origin:
            return None
        if origin in self.extra_origins or _is_local_origin(origin):
            return origin
        return None

    def _send_cors(self) -> None:
        origin = self._allowed_origin()
        if origin is None:
            return
        self.send_header("Access-Control-Allow-Origin", origin)
        # El origen admitido depende de la cabecera `Origin`, asi que una cache
        # intermedia no puede servirle a un origen la respuesta de otro.
        self.send_header("Vary", "Origin")

    def _send(self, status: HTTPStatus, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._send_cors()
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:  # noqa: N802
        """Comprobacion previa del navegador.

        Se dispara sola: mandar `Content-Type: application/json` o la cabecera
        `Prefer` -- las dos las manda la app -- convierte la peticion en una que
        el navegador consulta antes de hacer.
        """
        if self._allowed_origin() is None:
            self._send(HTTPStatus.FORBIDDEN, {"error": "origen no admitido"})
            return
        self.send_response(HTTPStatus.NO_CONTENT)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Prefer, Authorization")
        self.send_header("Access-Control-Max-Age", "600")
        self._send_cors()
        self.end_headers()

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

    def _autorizado(self) -> bool:
        """Comprueba la llave y, si falta, contesta 401."""
        cabecera = (self.headers.get("Authorization") or "").strip()
        presentado = cabecera[7:] if cabecera.lower().startswith("bearer ") else None
        if _token_ok(presentado, self.token):
            return True
        self._send(HTTPStatus.UNAUTHORIZED, {"error": "falta la llave del servicio"})
        return False

    def do_GET(self) -> None:  # noqa: N802
        # `/health` se deja sin llave a proposito: es como la app averigua si
        # hay servicio al otro lado, y un hosting necesita poder sondearlo para
        # saber si el contenedor esta vivo. No dice nada que valga nada.
        if self.path == "/health":
            self._send(HTTPStatus.OK, {"status": "ok", "model": "spectral-baseline-1.0"})
            return
        if not self._autorizado():
            return
        if self.path.startswith("/jobs/"):
            job = self.store.get(self.path.removeprefix("/jobs/"))
            if job is None:
                self._send(HTTPStatus.NOT_FOUND, {"error": "no existe ese trabajo"})
                return
            payload: dict[str, Any] = {
                "id": job.id,
                "state": job.state,
                "stage": job.stage,
                "progress": round(job.progress, 3),
            }
            if job.result is not None:
                payload["result"] = job.result
            if job.error is not None:
                payload["error"] = job.error
            self._send(HTTPStatus.OK, payload)
            return
        self._send(HTTPStatus.NOT_FOUND, {"error": "ruta desconocida"})

    def do_POST(self) -> None:  # noqa: N802
        if not self._autorizado():
            return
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
            work = lambda job=None: _transcribe_link(locator, self.config, job)  # noqa: E731
        else:
            work = lambda job=None: _transcribe_bytes(body, self.config, job)  # noqa: E731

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


def _transcribe_link(
    locator: str,
    config: TranscriptionConfig,
    job: Job | None = None,
) -> dict[str, Any]:
    if job is not None:
        # La descarga no sabe decir cuanto lleva -- es yt-dlp por dentro --
        # pero decir *que* se esta descargando ya separa "va" de "colgado".
        job.stage, job.progress = "Descargando el audio", 0.0
    signal, source = resolve(locator)
    result = transcribe(signal, sample_rate=22050, config=config, progress=_avisar(job, "Analizando"))
    payload = result.to_dict()
    payload["sourceKind"] = source.kind.value
    # Con una busqueda por nombre el usuario no eligio el video: lo eligio
    # `yt-dlp` quedandose con el primer resultado. Se devuelve cual fue para
    # que la pantalla pueda ensenarlo y el usuario sepa si acerto.
    if source.resolved_title:
        payload["resolvedTitle"] = source.resolved_title
    if source.query:
        payload["query"] = source.query
    return payload


def _run_job(job: Job, work: Any) -> None:
    try:
        job.result = work(job)
        job.stage, job.progress = "Listo", 1.0
        job.state = "done"
    except Exception as exc:
        job.error = str(exc)
        job.state = "failed"


def serve(
    port: int = 8765,
    host: str = "127.0.0.1",
    *,
    allow_origins: tuple[str, ...] = (),
    token: str = "",
) -> ThreadingHTTPServer:
    """Levanta el servidor y lo devuelve sin bloquear.

    :param allow_origins: origenes admitidos ademas de los locales. Hace falta
        si la app se sirve desde otro sitio: desde una pagina `https` solo se
        puede llamar a este servicio si el, a su vez, va por `https`.
    :param token: llave compartida que toda peticion debe traer en
        `Authorization: Bearer ...`. Vacia la desactiva.
    :raises ValueError: si se escucha fuera de `localhost` sin llave.

    Escuchar en `0.0.0.0` sin llave se rechaza aqui y no en la documentacion
    porque el fallo es grave y silencioso: este servicio descarga lo que le
    digan y gasta CPU por cada peticion. Publicado sin llave es un servicio de
    descargas gratis para cualquiera que de con la URL, a nombre de quien lo
    monto. Nadie se entera hasta que llega la factura o el bloqueo.
    """
    if not token and not _is_local_host(host):
        raise ValueError(
            f"escuchar en {host!r} sin llave deja el servicio abierto a cualquiera; "
            "pasa token=... (o la variable de entorno ANYTHING_PIANO_TOKEN)"
        )
    handler = type(
        "BoundHandler",
        (Handler,),
        {
            "store": JobStore(),
            "config": TranscriptionConfig(),
            "extra_origins": tuple(allow_origins),
            "token": token,
        },
    )
    return ThreadingHTTPServer((host, port), handler)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="anything-piano-server")
    # En un hosting el puerto y la direccion no los elige uno: los impone la
    # plataforma por variable de entorno, y un proceso que escuche en otro
    # sitio se da por muerto y se reinicia en bucle.
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT") or 8765))
    parser.add_argument("--host", default=os.environ.get("HOST") or "127.0.0.1")
    parser.add_argument(
        "--token",
        default=os.environ.get("ANYTHING_PIANO_TOKEN") or "",
        help=(
            "llave compartida que toda peticion debe traer. Obligatoria si se "
            "escucha fuera de localhost. Por variable: ANYTHING_PIANO_TOKEN."
        ),
    )
    parser.add_argument(
        "--allow-origin",
        action="append",
        default=[],
        metavar="ORIGEN",
        help=(
            "origen admitido ademas de los locales, p.ej. https://usuario.github.io. "
            "Se puede repetir. Por variable: ANYTHING_PIANO_ORIGINS, separados por comas."
        ),
    )
    args = parser.parse_args(argv)

    origenes = tuple(args.allow_origin) or tuple(
        o.strip() for o in (os.environ.get("ANYTHING_PIANO_ORIGINS") or "").split(",") if o.strip()
    )

    try:
        httpd = serve(args.port, args.host, allow_origins=origenes, token=args.token)
    except ValueError as exc:
        print(f"error: {exc}")
        return 2
    print(f"escuchando en http://{args.host}:{args.port}")
    print(f"llave: {'si' if args.token else 'no (solo local)'}")
    if origenes:
        print(f"origenes admitidos: {', '.join(origenes)}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nparado")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
