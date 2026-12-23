"""Servicio de transcripcion de Anything Piano.

Convierte una grabacion en la nube de notas que el cliente convierte en piano
roll. La frontera entre este servicio y el cliente es deliberada:

    servicio  ->  TranscriptionResult   (que notas suenan y cuando, en segundos)
    cliente   ->  Song                  (compases, manos, digitacion, secciones)

El servicio responde que suena; el cliente decide como se toca. Esa division
permite rehacer la musicalizacion (otro troceado, otra digitacion, otro nivel de
dificultad) sin volver a pasar el audio por el modelo, que es la parte cara.
"""

from .schema import NoteEvent, TranscriptionResult
from .transcribe import TranscriptionConfig, transcribe

__all__ = [
    "NoteEvent",
    "TranscriptionResult",
    "TranscriptionConfig",
    "transcribe",
]
