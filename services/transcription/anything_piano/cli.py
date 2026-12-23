"""Interfaz de linea de comandos del servicio.

    anything-piano-transcribe cancion.mp3
    anything-piano-transcribe "https://www.youtube.com/watch?v=..." -o tutorial.json

Existe por dos razones. La primera, obvia: poder transcribir algo sin levantar
un servidor. La segunda importa mas: el JSON que escribe es exactamente el que
consume `buildSong` en el cliente, asi que este comando es la forma de comprobar
que las dos mitades del sistema encajan sin montar las dos.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .ingest import IngestError, resolve
from .transcribe import TranscriptionConfig, transcribe


#: Los valores por defecto se leen de una instancia, no de la clase:
#: `TranscriptionConfig` usa `slots=True`, y en una dataclass con slots el
#: atributo de clase es el descriptor del slot, no el valor por defecto.
_DEFAULTS = TranscriptionConfig()


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="anything-piano-transcribe",
        description="Convierte una grabacion o un enlace en notas de piano.",
    )
    parser.add_argument(
        "source",
        help="archivo de audio (mp3, wav, m4a...) o enlace de YouTube, TikTok o Instagram",
    )
    parser.add_argument(
        "-o", "--output", type=Path,
        help="archivo JSON de salida; por defecto, la salida estandar",
    )
    parser.add_argument(
        "--onset-threshold", type=float, default=_DEFAULTS.onset_threshold,
        help="umbral de la rama de ataque (0..1). Subirlo pierde notas suaves; "
             "bajarlo inventa ataques dobles en el transitorio del martillo",
    )
    parser.add_argument(
        "--frame-threshold", type=float, default=_DEFAULTS.frame_threshold,
        help="umbral de la rama de sostenimiento (0..1). Es lo que decide donde "
             "termina cada nota, no donde empieza",
    )
    parser.add_argument(
        "--min-confidence", type=float, default=_DEFAULTS.min_confidence,
        help="confianza minima para conservar una nota (0..1)",
    )
    parser.add_argument(
        "--indent", type=int, default=2,
        help="sangrado del JSON; 0 para una sola linea",
    )
    parser.add_argument("-q", "--quiet", action="store_true", help="no escribir el resumen")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    try:
        signal, source = resolve(args.source)
    except IngestError as exc:
        print(f"error al importar: {exc}", file=sys.stderr)
        return 2

    if not args.quiet:
        print(f"fuente: {source.kind.value}", file=sys.stderr)

    config = TranscriptionConfig(
        onset_threshold=args.onset_threshold,
        frame_threshold=args.frame_threshold,
        min_confidence=args.min_confidence,
    )
    result = transcribe(signal, sample_rate=22050, config=config)

    payload = result.to_json(indent=args.indent or None)
    if args.output:
        args.output.write_text(payload, encoding="utf-8")
        if not args.quiet:
            print(f"escrito {args.output}", file=sys.stderr)
    else:
        print(payload)

    if not args.quiet:
        print(result.summary(), file=sys.stderr)
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
