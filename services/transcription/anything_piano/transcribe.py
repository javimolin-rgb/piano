"""Pipeline de transcripcion: de un archivo de audio a notas.

Decodificacion
--------------
La parte interesante no es el modelo sino como se leen sus salidas. La regla,
tomada de Onsets and Frames, es:

    una nota NACE en (t, p) si onset[t, p] supera el umbral de ataque
    y VIVE mientras frame[t, p] supere el umbral de permanencia

El orden importa. Si se decidiera solo con `frame`, dos notas repetidas deprisa
se fundirian en una larga y el pedal de resonancia convertiria una frase en un
borron. Exigir el permiso de `onset` para nacer es lo que separa "sigue sonando"
de "ha vuelto a sonar", que es justo la distincion que necesita el modo espera:
sin ella, la app daria por tocada una repeticion que el usuario no ha tocado.
"""

from __future__ import annotations

from collections.abc import Callable

from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from scipy import ndimage

from .audio import TARGET_SAMPLE_RATE, load_audio, normalize
from .key import estimate_key
from .model import N_KEYS, Posteriorgram, SpectralBaselineModel, TranscriptionModel
from .schema import PIANO_LOWEST_MIDI, NoteEvent, TranscriptionResult
from .tempo import estimate_tempo


@dataclass(slots=True)
class TranscriptionConfig:
    """Parametros de decodificacion.

    Los umbrales son el mando principal: subirlos limpia el resultado pero pierde
    notas suaves, bajarlos recoge todo pero mete fantasmas. 0.5 es el valor de la
    implementacion de referencia de Onsets and Frames y el punto de partida
    razonable para ambos.
    """

    #: Umbral de la rama de ataques.
    onset_threshold: float = 0.5
    #: Umbral de la rama de permanencia.
    frame_threshold: float = 0.4
    #: Duracion minima de una nota, en segundos. Por debajo es un artefacto.
    min_duration_sec: float = 0.045
    #: Margen tras el ataque dentro del cual se espera a que la rama de
    #: sostenimiento confirme la nota. Hace falta porque el ataque se detecta
    #: como derivada temporal y la derivada es maxima a mitad de la subida,
    #: cuando el nivel todavia no ha llegado: durante unos pocos fotogramas la
    #: nota ya ha nacido pero aun no se sostiene. Sin este margen la primera nota
    #: de una frase -- la que no tiene ninguna otra sonando que le levante el
    #: nivel de partida -- nacia y moria en el mismo fotograma.
    onset_grace_sec: float = 0.06
    #: Duracion maxima. Protege del pedal pisado, que si no alarga sin fin.
    max_duration_sec: float = 8.0
    #: Separacion minima entre dos ataques de la misma tecla, en segundos.
    #:
    #: Un trino humano rapido ronda las 12 notas por segundo (83 ms por nota),
    #: asi que 60 ms deja pasar cualquier repeticion real y filtra el doble
    #: disparo del detector sobre un unico golpe.
    min_repeat_sec: float = 0.06
    #: Confianza minima para conservar una nota.
    min_confidence: float = 0.25
    #: Subida minima de energia cruda en el ataque, como fraccion del nivel de
    #: esa tecla. Por debajo, lo que hay ahi no lo ha puesto un martillo: es el
    #: parcial de otra nota, o el ensanchamiento de una linea al soltar la
    #: tecla. Barrido sobre 16 casos (82 notas): sin esta prueba quedan siete
    #: notas fantasma, con ella una sola, y no se pierde ninguna real.
    raw_rise_ratio: float = 0.05
    #: Maximo de notas simultaneas. Diez dedos, mas margen para el pedal.
    max_polyphony: int = 12
    #: Referencia de afinacion.
    a4: float = 440.0
    #: Numero de notas mas fuertes que se conservan si se pasa de polifonia.
    sustain_pedal_spans: list[tuple[float, float]] = field(default_factory=list)


def transcribe(
    source: str | Path | np.ndarray,
    *,
    sample_rate: int | None = None,
    model: TranscriptionModel | None = None,
    config: TranscriptionConfig | None = None,
    progress: Callable[[float], None] | None = None,
) -> TranscriptionResult:
    """Transcribe una grabacion.

    :param source: ruta a un archivo de audio, o una senal mono ya cargada.
    :param sample_rate: obligatorio si `source` es una senal.
    :param model: modelo a usar; por defecto, el de procesado de senal.
    :param config: parametros de decodificacion.
    :param progress: fraccion hecha, de 0 a 1. Transcribir una cancion de tres
        minutos lleva minutos; sin esto, quien espera no puede distinguir si
        avanza o se colgo.
    """
    cfg = config or TranscriptionConfig()
    engine = model or SpectralBaselineModel(a4=cfg.a4)

    if isinstance(source, np.ndarray):
        if sample_rate is None:
            raise ValueError("hace falta sample_rate cuando se pasa una senal")
        audio, sr = np.asarray(source, dtype=np.float64), sample_rate
    else:
        audio, sr = load_audio(source, TARGET_SAMPLE_RATE)

    audio = normalize(audio)
    if audio.size == 0:
        return _empty_result(engine)

    posteriorgram = engine.predict(audio, sr, progress=progress)
    notes = decode_notes(posteriorgram, cfg)

    if not notes:
        return _empty_result(engine)

    onset_times = np.array([n.onsetSec for n in notes])
    onset_strengths = np.array([n.confidence * (n.velocity / 127.0) for n in notes])
    tempo = estimate_tempo(onset_times, onset_strengths)

    midis = np.array([n.midi for n in notes])
    durations = np.array([n.duration_sec for n in notes])
    key_root, key_is_minor, _ = estimate_key(midis, durations)

    return TranscriptionResult(
        notes=notes,
        tempoBpm=round(tempo.tempo_bpm, 2),
        timeSignature=tempo.time_signature,
        downbeatOffsetSec=round(tempo.downbeat_offset_sec, 4),
        keyRoot=key_root,
        keyIsMinor=key_is_minor,
        sustainPedal=list(cfg.sustain_pedal_spans),
        model=engine.name,
    )


def decode_notes(p: Posteriorgram, cfg: TranscriptionConfig) -> list[NoteEvent]:
    """Convierte los posteriorgramas en una lista de notas.

    Recorre cada tecla por separado: las 88 son independientes una vez el modelo
    ha hecho su trabajo, y tratarlas asi hace la decodificacion lineal en el
    numero de fotogramas.
    """
    notes: list[NoteEvent] = []
    frame_sec = 1.0 / p.frame_rate

    # Subida de energia cruda, tecla a tecla, para distinguir una nota tocada
    # de un artefacto de la cancelacion o de un apagado. Se suaviza con una
    # mediana de tres fotogramas para que un hueco suelto no la anule.
    if p.raw is not None:
        smoothed_raw = ndimage.median_filter(p.raw, size=(3, 1), mode="nearest")
        raw_rise = np.maximum(np.diff(smoothed_raw, axis=0, prepend=smoothed_raw[:1]), 0.0)
    else:
        raw_rise = None

    for key in range(N_KEYS):
        midi = PIANO_LOWEST_MIDI + key
        onset_curve = p.onset[:, key]
        frame_curve = p.frame[:, key]

        for start in _onset_frames(onset_curve, cfg.onset_threshold, cfg.min_repeat_sec, p.frame_rate):
            body = _frame_support(frame_curve, start, cfg, p.frame_rate)
            if body is None:
                # Ataque sin cuerpo que lo confirme: un transitorio, no una nota.
                continue
            end = _note_end(frame_curve, body, cfg, p.frame_rate)
            # La nota se fecha en el ataque, no en el fotograma en que el nivel
            # acaba de cruzar: el ataque es lo que el oido situa en el tiempo, y
            # es lo que debe cuadrar con la rejilla al cuantizar.
            duration = (end - start) * frame_sec
            if duration < cfg.min_duration_sec:
                continue

            # La confianza combina las dos ramas: cuanto afirma el ataque y
            # cuanto se sostiene despues. Una nota con ataque claro pero sin
            # cuerpo suele ser un golpe o un chasquido, no una nota.
            if raw_rise is not None:
                # Ventana corta alrededor del ataque: la derivada culmina a
                # mitad de la subida, no donde el nivel ya ha llegado.
                lo = max(0, start - 2)
                hi = min(raw_rise.shape[0], start + 3)
                rise = float(raw_rise[lo:hi, key].max())
                level = float(p.raw[lo:hi, key].max())
                if rise < cfg.raw_rise_ratio * level:
                    continue

            onset_conf = float(onset_curve[start])
            hold_conf = float(np.mean(frame_curve[body:end])) if end > body else 0.0
            confidence = float(np.sqrt(max(0.0, onset_conf) * max(0.0, hold_conf)))
            if confidence < cfg.min_confidence:
                continue

            velocity = int(round(1 + 126 * float(p.velocity[start, key])))
            notes.append(
                NoteEvent(
                    midi=midi,
                    onsetSec=round(start * frame_sec, 4),
                    offsetSec=round(start * frame_sec + duration, 4),
                    velocity=velocity,
                    confidence=round(confidence, 4),
                )
            )

    notes.sort(key=lambda n: (n.onsetSec, n.midi))
    notes = _merge_overlapping_unisons(notes)
    return _limit_polyphony(notes, cfg.max_polyphony)


def _onset_frames(
    curve: np.ndarray,
    threshold: float,
    min_repeat_sec: float,
    frame_rate: float,
) -> list[int]:
    """Fotogramas donde nace una nota: maximos locales por encima del umbral."""
    if curve.size == 0:
        return []

    above = curve >= threshold
    if not above.any():
        return []

    # Un ataque ocupa varios fotogramas consecutivos por encima del umbral; se
    # toma el maximo de cada tramo como el instante del ataque.
    labels, count = ndimage.label(above)
    if count == 0:
        return []

    peaks = []
    for region in range(1, count + 1):
        idx = np.flatnonzero(labels == region)
        peaks.append(int(idx[np.argmax(curve[idx])]))

    # Tiempo muerto entre repeticiones de la misma tecla.
    min_gap = max(1, int(round(min_repeat_sec * frame_rate)))
    kept: list[int] = []
    for peak in peaks:
        if kept and peak - kept[-1] < min_gap:
            # Se queda el mas fuerte de los dos.
            if curve[peak] > curve[kept[-1]]:
                kept[-1] = peak
            continue
        kept.append(peak)
    return kept


def _note_end(
    frame_curve: np.ndarray,
    start: int,
    cfg: TranscriptionConfig,
    frame_rate: float,
) -> int:
    """Primer fotograma en que la nota deja de sostenerse."""
    max_frames = int(round(cfg.max_duration_sec * frame_rate))
    limit = min(len(frame_curve), start + max_frames)
    end = start + 1
    while end < limit and frame_curve[end] >= cfg.frame_threshold:
        end += 1
    return end


def _frame_support(
    frame_curve: np.ndarray,
    start: int,
    cfg: TranscriptionConfig,
    frame_rate: float,
) -> int | None:
    """Primer fotograma desde el ataque en que la nota se sostiene de verdad.

    La regla de Onsets & Frames dice que una nota nace donde dispara el ataque y
    vive mientras la rama de sostenimiento la mantenga. Las dos ramas, sin
    embargo, no cruzan su umbral a la vez: el ataque es una derivada y culmina a
    mitad de la subida, mientras que el sostenimiento mide nivel y no cruza hasta
    que la subida ha terminado. Entre uno y otro median unos pocos fotogramas.

    Tomar el ataque al pie de la letra hacia que la nota naciera en un fotograma
    donde el sostenimiento aun valia 0,25 y muriera ahi mismo, con duracion cero,
    para acabar descartada por `min_duration_sec`. Se notaba justo donde mas
    molesta: en la primera nota de cada frase, la unica que no tiene otra nota
    sonando que le levante el nivel de partida. En una escala se detectaban las
    ocho menos la primera.

    Asi que se concede un margen: se busca el sostenimiento desde el ataque hasta
    `onset_grace_sec` despues. Si aparece, la nota es buena y se fecha en el
    ataque. Si no aparece, el ataque no tenia cuerpo detras y se descarta, que es
    como se siguen filtrando los golpes y los chasquidos.
    """
    grace = max(1, int(round(cfg.onset_grace_sec * frame_rate)))
    limit = min(len(frame_curve), start + grace + 1)
    for t in range(start, limit):
        if frame_curve[t] >= cfg.frame_threshold:
            return t
    return None


def _merge_overlapping_unisons(notes: list[NoteEvent]) -> list[NoteEvent]:
    """Funde notas de la misma altura que se solapan en el tiempo.

    Una tecla no puede volver a sonar sin haberse soltado antes, asi que dos
    notas de la misma altura solapadas son fisicamente imposibles: es el detector
    de ataques que ha disparado dos veces sobre el mismo golpe, normalmente
    porque el transitorio del martillo tiene dos picos de energia. Se conserva el
    ataque mas temprano y el final mas tardio, y la confianza del mas fiable.

    No se confunde con un trino: en un trino la nota se suelta entre golpe y
    golpe, asi que los intervalos no se solapan y esta funcion no los toca.
    """
    by_pitch: dict[int, NoteEvent] = {}
    out: list[NoteEvent] = []

    for note in notes:
        previous = by_pitch.get(note.midi)
        if previous is not None and note.onsetSec < previous.offsetSec:
            previous.offsetSec = max(previous.offsetSec, note.offsetSec)
            previous.velocity = max(previous.velocity, note.velocity)
            previous.confidence = max(previous.confidence, note.confidence)
            continue
        by_pitch[note.midi] = note
        out.append(note)

    return out


def _limit_polyphony(notes: list[NoteEvent], max_polyphony: int) -> list[NoteEvent]:
    """Recorta los instantes con mas notas simultaneas de las posibles.

    Mas de doce notas a la vez en un piano solo significa casi siempre que el
    modelo ha metido armonicos como notas. Se conservan las de mayor confianza,
    que es la decision que menos dano hace: una nota interna sobrante molesta
    menos al estudiante que una nota fantasma que la app le exige tocar.
    """
    if max_polyphony <= 0 or not notes:
        return notes

    # Barrido por eventos: +1 al empezar una nota, -1 al acabar.
    drop: set[int] = set()
    for i, note in enumerate(notes):
        if i in drop:
            continue
        overlapping = [
            j
            for j, other in enumerate(notes)
            if j not in drop and other.onsetSec < note.offsetSec and other.offsetSec > note.onsetSec
        ]
        if len(overlapping) <= max_polyphony:
            continue
        overlapping.sort(key=lambda j: notes[j].confidence)
        for j in overlapping[: len(overlapping) - max_polyphony]:
            drop.add(j)

    return [n for i, n in enumerate(notes) if i not in drop]


def _empty_result(model: TranscriptionModel) -> TranscriptionResult:
    return TranscriptionResult(
        notes=[],
        tempoBpm=120.0,
        timeSignature=(4, 4),
        downbeatOffsetSec=0.0,
        keyRoot=0,
        keyIsMinor=False,
        sustainPedal=[],
        model=model.name,
    )
