"""De una fuente a una forma de onda.

Es el primer tramo del recorrido que el encargo pedia estudiar: "desde que se
importa una cancion". Anything Piano acepta dos clases de fuente, y conviene no
confundirlas porque tienen propiedades distintas:

- un archivo de audio que sube el usuario (mp3, wav, m4a, flac, ogg);
- un enlace de YouTube, TikTok o Instagram, del que hay que extraer el audio.

No hay Spotify, y conviene decirlo porque es lo primero que la gente supone: su
API no entrega el audio, solo metadatos y fragmentos de treinta segundos, asi que
ningun servicio de este tipo puede transcribir desde Spotify por mucho que
quiera.

La descarga vive detras de una interfaz
---------------------------------------
Extraer el audio de un enlace depende de un programa externo (`yt-dlp`) y de la
red, dos cosas que no deben estar metidas dentro de la logica de transcripcion:
harian imposible probar nada sin salir a internet, y atarian el servicio a los
vaivenes de cada plataforma. Por eso la resolucion de una fuente es una interfaz
con dos implementaciones: una local, que solo lee archivos, y otra que delega en
`yt-dlp` cuando esta disponible.

Cuando no esta, el servicio *falla diciendolo*. Se prefiere un error explicito a
devolver silencio o un audio de relleno: una transcripcion vacia parece un fallo
del modelo y manda a quien la lea a mirar al sitio equivocado.
"""

from __future__ import annotations

import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, replace
from enum import Enum
from pathlib import Path

import numpy as np

from .audio import TARGET_SAMPLE_RATE, load_audio


class SourceKind(str, Enum):
    """De donde viene una cancion. Coincide con `SourceKind` del cliente."""

    AUDIO_UPLOAD = "audioUpload"
    YOUTUBE = "youtube"
    TIKTOK = "tiktok"
    INSTAGRAM = "instagram"


#: Extensiones que el servicio acepta como subida directa.
AUDIO_SUFFIXES = frozenset({".mp3", ".wav", ".m4a", ".flac", ".ogg", ".aac", ".aiff"})

#: Dominios de cada plataforma. Se comparan contra el host, no contra la URL
#: entera, para que un parametro de consulta no pueda hacerse pasar por otro
#: sitio.
_HOSTS: dict[SourceKind, tuple[str, ...]] = {
    SourceKind.YOUTUBE: ("youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "music.youtube.com"),
    SourceKind.TIKTOK: ("tiktok.com", "www.tiktok.com", "vm.tiktok.com", "vt.tiktok.com"),
    SourceKind.INSTAGRAM: ("instagram.com", "www.instagram.com"),
}

_URL_RE = re.compile(r"^https?://", re.IGNORECASE)

#: Prefijo de una busqueda por nombre, en vez de un enlace concreto.
#:
#: Quien quiere tocar una cancion sabe su nombre, no su URL. Obligarle a salir
#: a buscarla, copiar el enlace y volver es trabajo que puede hacer `yt-dlp`,
#: que resuelve `ytsearch1:` por su cuenta. Se escribe `ytsearch:` sin numero
#: porque el numero lo pone esta capa: pedir mas de un resultado seria
#: descargar varios videos para tirar todos menos uno.
_SEARCH_PREFIX = "ytsearch:"


class IngestError(RuntimeError):
    """La fuente no se pudo convertir en audio."""


@dataclass(frozen=True)
class Source:
    """Una fuente ya clasificada."""

    kind: SourceKind
    #: Ruta en disco si es una subida, URL si es un enlace, texto si es una
    #: busqueda.
    locator: str
    #: Texto buscado, si la fuente era una busqueda por nombre.
    query: str | None = None
    #: Titulo de lo que se acabo descargando.
    #:
    #: Con una busqueda, el usuario no eligio el video: lo eligio `yt-dlp`
    #: quedandose con el primer resultado. Decirle cual es la diferencia entre
    #: que pueda comprobarlo y que tenga que adivinarlo cuando la
    #: transcripcion no se parece a lo que esperaba.
    resolved_title: str | None = None

    @property
    def is_link(self) -> bool:
        return self.kind is not SourceKind.AUDIO_UPLOAD

    @property
    def is_search(self) -> bool:
        return self.query is not None


def classify(locator: str) -> Source:
    """Decide que clase de fuente es `locator`.

    Un enlace se reconoce por el host, no por una subcadena suelta: buscar
    "youtube" dentro de la URL daria por bueno
    `https://ejemplo.com/?x=youtube.com`, que no es de YouTube.
    """
    text = locator.strip()
    if not text:
        raise IngestError("la fuente esta vacia")

    if text.lower().startswith(_SEARCH_PREFIX):
        query = text[len(_SEARCH_PREFIX):].strip()
        if not query:
            raise IngestError("la busqueda esta vacia")
        return Source(SourceKind.YOUTUBE, text, query=query)

    if _URL_RE.match(text):
        from urllib.parse import urlparse

        host = (urlparse(text).hostname or "").lower()
        for kind, hosts in _HOSTS.items():
            if host in hosts:
                return Source(kind, text)
        raise IngestError(
            f"el dominio '{host}' no es una fuente admitida; "
            "se aceptan YouTube, TikTok e Instagram, o un archivo de audio"
        )

    path = Path(text)
    if path.suffix.lower() not in AUDIO_SUFFIXES:
        raise IngestError(
            f"'{path.suffix or path.name}' no es un formato de audio admitido; "
            f"se aceptan {', '.join(sorted(AUDIO_SUFFIXES))}"
        )
    if not path.exists():
        raise IngestError(f"no existe el archivo {path}")
    return Source(SourceKind.AUDIO_UPLOAD, str(path))


def resolve(
    locator: str,
    *,
    sample_rate: int = TARGET_SAMPLE_RATE,
    downloader: str | None = None,
) -> tuple[np.ndarray, Source]:
    """Convierte una fuente en una forma de onda monofonica.

    :param downloader: programa que extrae el audio de un enlace. Por defecto se
        busca `yt-dlp` en el PATH. Se deja inyectar para poder probar el camino
        de los enlaces sin red.
    """
    source = classify(locator)
    if not source.is_link:
        signal, _ = load_audio(source.locator, target_sr=sample_rate)
        return signal, source

    tool = downloader or shutil.which("yt-dlp")
    if tool is None:
        raise IngestError(
            "para importar desde un enlace hace falta 'yt-dlp' en el PATH. "
            "El servicio no devuelve audio vacio en su lugar a proposito: una "
            "transcripcion vacia parece un fallo del modelo y despista."
        )

    with tempfile.TemporaryDirectory(prefix="anything-piano-") as tmp:
        target = Path(tmp) / "audio.%(ext)s"
        # Con una busqueda se le pide a `yt-dlp` el primer resultado; con un
        # enlace, el enlace tal cual.
        locator = f"ytsearch1:{source.query}" if source.is_search else source.locator
        try:
            completed = subprocess.run(
                [
                    tool,
                    "--no-playlist",
                    "--extract-audio",
                    "--audio-format", "wav",
                    "--output", str(target),
                    # Imprime el titulo de lo que descarga, para poder
                    # devolverselo a quien busco por nombre.
                    "--print", "before_dl:%(title)s",
                    locator,
                ],
                check=True,
                capture_output=True,
                timeout=600,
            )
        except subprocess.TimeoutExpired as exc:
            raise IngestError("la descarga tardo demasiado") from exc
        except subprocess.CalledProcessError as exc:
            detail = (exc.stderr or b"").decode("utf-8", "replace").strip().splitlines()
            raise IngestError(
                f"no se pudo extraer el audio del enlace: {detail[-1] if detail else 'error desconocido'}"
            ) from exc

        produced = sorted(Path(tmp).glob("audio.*"))
        if not produced:
            raise IngestError("la descarga no dejo ningun archivo de audio")

        title = (completed.stdout or b"").decode("utf-8", "replace").strip().splitlines()
        resolved = title[-1].strip() if title else None

        signal, _ = load_audio(str(produced[0]), target_sr=sample_rate)
        return signal, replace(source, resolved_title=resolved or None)
