"""Esquema de intercambio con el cliente.

El JSON que produce este modulo es exactamente el `TranscriptionResult` que
consume `buildSong` en el paquete core. Cualquier cambio aqui hay que
reflejarlo alli; por eso los nombres de campo van en camelCase pese a ser
Python, para que el JSON no necesite traduccion intermedia.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from typing import Any

#: Las 88 teclas del piano: La0 a Do8.
PIANO_LOWEST_MIDI = 21
PIANO_HIGHEST_MIDI = 108


@dataclass(slots=True)
class NoteEvent:
    """Una nota detectada, en tiempo continuo."""

    midi: int
    onsetSec: float
    offsetSec: float
    velocity: int
    confidence: float

    def __post_init__(self) -> None:
        if not PIANO_LOWEST_MIDI <= self.midi <= PIANO_HIGHEST_MIDI:
            raise ValueError(f"MIDI {self.midi} fuera del piano")
        if self.onsetSec < 0:
            raise ValueError(f"la nota MIDI {self.midi} empieza antes del principio")
        if self.offsetSec <= self.onsetSec:
            raise ValueError(f"la nota MIDI {self.midi} no tiene duracion positiva")
        self.velocity = int(max(1, min(127, self.velocity)))
        self.confidence = float(max(0.0, min(1.0, self.confidence)))

    @property
    def duration_sec(self) -> float:
        return self.offsetSec - self.onsetSec


@dataclass(slots=True)
class TranscriptionResult:
    """Lo que el servicio devuelve al cliente."""

    notes: list[NoteEvent]
    tempoBpm: float
    timeSignature: tuple[int, int]
    downbeatOffsetSec: float
    keyRoot: int
    keyIsMinor: bool
    sustainPedal: list[tuple[float, float]] = field(default_factory=list)
    model: str = "unknown"

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        # Las tuplas se serializan como listas para que el JSON sea el esperado.
        data["timeSignature"] = list(self.timeSignature)
        data["sustainPedal"] = [list(span) for span in self.sustainPedal]
        return data

    def to_json(self, indent: int | None = None) -> str:
        return json.dumps(self.to_dict(), indent=indent, ensure_ascii=False)

    @property
    def duration_sec(self) -> float:
        return max((n.offsetSec for n in self.notes), default=0.0)

    def summary(self) -> str:
        """Resumen de una linea, para la consola."""
        if not self.notes:
            return "sin notas"
        pitches = [n.midi for n in self.notes]
        key_names = ["Do", "Do#", "Re", "Mib", "Mi", "Fa", "Fa#", "Sol", "Lab", "La", "Sib", "Si"]
        mode = "menor" if self.keyIsMinor else "mayor"
        return (
            f"{len(self.notes)} notas, {self.duration_sec:.1f} s, "
            f"{self.tempoBpm:.1f} bpm, {key_names[self.keyRoot % 12]} {mode}, "
            f"rango MIDI {min(pitches)}-{max(pitches)}"
        )
