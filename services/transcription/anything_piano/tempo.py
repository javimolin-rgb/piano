"""Estimacion de tempo, fase del primer tiempo y compas.

Metodo
------
Se construye una funcion de novedad a partir de los ataques detectados
(ponderados por su confianza) y se busca el periodo que mejor la explica,
probando cada tempo candidato con todas sus fases. Es el mismo principio que un
banco de resonadores en peine: en el tempo correcto, los ataques se alinean con
los pulsos y la suma se dispara.

El problema de la octava metrica
--------------------------------
Un tempo y su doble explican los ataques igual de bien: si los ataques caen cada
0.5 s, tanto 120 bpm (uno por ataque) como 60 bpm (uno cada dos) encajan. Es
genuinamente ambiguo, y los humanos lo resuelven por preferencia perceptiva: el
pulso que la gente marca con el pie ronda los 100-120 bpm. Se aplica por tanto
una ventana de preferencia centrada ahi, que es lo que hace que el resultado
coincida con el tempo que un musico diria.

El compas
---------
Se decide entre binario y ternario mirando donde se acumulan los ataques fuertes:
si los ataques destacados caen cada tres pulsos, es 3/4; si cada cuatro, 4/4. Se
usa la energia de los ataques, no su numero, porque el tiempo fuerte de un compas
se marca con mas peso aunque haya el mismo numero de notas.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass(slots=True)
class TempoEstimate:
    tempo_bpm: float
    downbeat_offset_sec: float
    time_signature: tuple[int, int]
    confidence: float


#: Centro de la ventana de preferencia perceptiva de tempo, en bpm.
PREFERRED_TEMPO_BPM = 110.0
#: Anchura de esa ventana, en octavas metricas.
PREFERENCE_WIDTH_OCTAVES = 0.7
#: Barrido sobre ocho figuraciones de tempo conocido: de 0,4 a 0,7 aciertan
#: siete de ocho; de 0,8 en adelante, seis, porque una corriente de corcheas a
#: 100 se lee como negras a 200 -- todos los ataques caen en el pulso, asi que
#: la alineacion es el doble y la preferencia ya no la compensa. Se toma el
#: extremo ancho de esa meseta: estrechar mas no gana nada y empuja hacia el
#: centro las piezas que de verdad van muy rapidas o muy lentas.

#: Pendiente del kernel triangular de alineacion: el credito llega a cero a
#: `1 / KERNEL_SHARPNESS` pulsos del pulso, es decir a un tercio de pulso, unos
#: 167 ms a 120 bpm. Holgado para el rubato de una persona y estrecho para que
#: un ataque lejano no puntue.
#:
#: Empezo valiendo 2, con lo que el credito solo se anulaba a medio pulso: es
#: decir, *cualquier* ataque puntuaba algo en *cualquier* tempo. Con tanto
#: credito parcial repartido, un tempo que reparte el error por igual entre
#: todos los ataques puede ganarle a otro que los clava: con corcheas a 120 bpm
#: salia elegido 96, donde los ataques no caen en ninguna subdivision limpia.
KERNEL_SHARPNESS = 3.0


def estimate_tempo(
    onset_times: np.ndarray,
    onset_strengths: np.ndarray | None = None,
    *,
    min_bpm: float = 50.0,
    max_bpm: float = 200.0,
    step_bpm: float = 0.5,
    phases: int = 24,
) -> TempoEstimate:
    """Estima tempo, fase y compas a partir de los ataques."""
    times = np.asarray(onset_times, dtype=float)
    if times.size < 2:
        return TempoEstimate(120.0, float(times[0]) if times.size else 0.0, (4, 4), 0.0)

    order = np.argsort(times)
    times = times[order]
    if onset_strengths is None:
        strengths = np.ones_like(times)
    else:
        strengths = np.asarray(onset_strengths, dtype=float)[order]

    first = float(times[0])
    span = max(1e-6, float(times[-1]) - first)
    total_strength = max(1e-9, float(np.sum(strengths)))

    best = TempoEstimate(120.0, first, (4, 4), 0.0)
    best_score = -np.inf

    for bpm in np.arange(min_bpm, max_bpm + step_bpm, step_bpm):
        beat_sec = 60.0 / bpm
        preference = _tempo_preference(float(bpm))

        for p in range(phases):
            phase = (p / phases) * beat_sec
            rel = (times - first - phase) / beat_sec
            err = np.abs(rel - np.round(rel))
            # Kernel triangular centrado en el pulso.
            alignment = float(np.sum(strengths * np.maximum(0.0, 1.0 - KERNEL_SHARPNESS * err)))
            # Normalizado por la fuerza total de los ataques, no por el numero de
            # pulsos. Dividir por el numero de pulsos parecia lo natural -- evita
            # premiar a un tempo rapido solo por tener mas sitios donde acertar
            # -- pero se pasa de largo y premia a los lentos: un tempo lento
            # tiene pocos pulsos, asi que el cociente crece aunque la mayoria de
            # los ataques caigan fuera. Con ataques cada 0,3 s elegia 66,5 bpm,
            # donde los ataques son tresillos, por delante de 100, donde son
            # corcheas limpias.
            #
            # Dividiendo por la fuerza total, la puntuacion pasa a ser "que
            # fraccion de la energia de ataque cae sobre un pulso", que no
            # favorece a ningun lado: vale 1 para el tempo mas rapido que explica
            # todos los ataques, y de frenar esa carrera hacia arriba ya se ocupa
            # la ventana de preferencia, que es donde debe estar ese criterio.
            score = (alignment / total_strength) * preference

            if score > best_score:
                best_score = score
                best = TempoEstimate(float(bpm), first + phase, (4, 4), 0.0)

    best.time_signature = _estimate_meter(times, strengths, best.tempo_bpm, best.downbeat_offset_sec)
    # La confianza se normaliza por la fuerza media: una pieza con muchos ataques
    # no es mas fiable solo por tener mas.
    # `best_score` ya esta normalizado a [0,1] por la fuerza total, asi que la
    # confianza es el propio score: la fraccion de energia de ataque que cuadra
    # con la rejilla, atenuada por lo inverosimil que sea el tempo.
    best.confidence = float(min(1.0, max(0.0, best_score)))
    return best


def _tempo_preference(bpm: float) -> float:
    """Ventana de preferencia perceptiva, gaussiana en escala logaritmica.

    Se mide en octavas metricas porque la ambiguedad es multiplicativa: 60 y 120
    estan tan cerca entre si, perceptivamente, como 120 y 240.
    """
    octaves = np.log2(bpm / PREFERRED_TEMPO_BPM)
    return float(np.exp(-0.5 * (octaves / PREFERENCE_WIDTH_OCTAVES) ** 2))


def _estimate_meter(
    times: np.ndarray,
    strengths: np.ndarray,
    tempo_bpm: float,
    downbeat_offset_sec: float,
) -> tuple[int, int]:
    """Decide entre 4/4 y 3/4 por la periodicidad de los acentos."""
    beat_sec = 60.0 / tempo_bpm
    beat_index = np.round((times - downbeat_offset_sec) / beat_sec).astype(int)

    best_meter, best_contrast = 4, -np.inf
    for meter in (2, 3, 4):
        position = beat_index % meter
        downbeat_energy = float(np.sum(strengths[position == 0]))
        other_energy = float(np.sum(strengths[position != 0]))
        n_down = max(1, int(np.sum(position == 0)))
        n_other = max(1, int(np.sum(position != 0)))
        # Contraste entre el peso medio del tiempo fuerte y el de los demas.
        contrast = (downbeat_energy / n_down) - (other_energy / n_other)
        if contrast > best_contrast:
            best_contrast = contrast
            best_meter = meter

    # El 2/4 real es raro en el repertorio que la gente quiere tocar, y se
    # confunde constantemente con 4/4; se prefiere 4/4 salvo evidencia clara.
    if best_meter == 2:
        best_meter = 4
    return (best_meter, 4)
