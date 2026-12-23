"""Estimacion de tonalidad.

Se usa el metodo de Krumhansl y Schmuckler: se construye el perfil de las doce
clases de altura de la pieza (cuanto suena cada nota, ponderado por duracion) y
se correlaciona con los perfiles de tonalidad mayor y menor obtenidos
experimentalmente por Krumhansl y Kessler (1982), en las doce transposiciones.
Gana la correlacion mas alta.

Para que sirve
--------------
No es un adorno. La tonalidad decide como se escribe cada tecla negra: la misma
tecla es Fa# en Sol mayor y Solb en Reb mayor. Si la app etiqueta las notas con
el nombre equivocado, el estudiante aprende mal la pieza, y el que lea partitura
ve una contradiccion con lo que tiene delante.

La ponderacion es por duracion, no por numero de ataques: en un acompanamiento
de corcheas repetidas la nota del bajo aparece muchas veces pero define menos la
tonalidad que una nota larga de la melodia.
"""

from __future__ import annotations

import numpy as np

# Perfiles de Krumhansl y Kessler (1982), en el orden de las clases de altura
# empezando por la tonica.
MAJOR_PROFILE = np.array(
    [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
)
MINOR_PROFILE = np.array(
    [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
)


def pitch_class_profile(midis: np.ndarray, durations: np.ndarray) -> np.ndarray:
    """Perfil de las doce clases de altura, ponderado por duracion."""
    profile = np.zeros(12)
    for midi, dur in zip(midis, durations, strict=False):
        profile[int(midi) % 12] += float(dur)
    return profile


def estimate_key(midis: np.ndarray, durations: np.ndarray) -> tuple[int, bool, float]:
    """Estima la tonalidad.

    :returns: (tonica 0..11 con 0 = Do, es_menor, confianza 0..1)
    """
    profile = pitch_class_profile(np.asarray(midis), np.asarray(durations))
    if profile.sum() <= 0:
        return 0, False, 0.0

    best_root, best_minor, best_score = 0, False, -2.0
    second_best = -2.0

    for root in range(12):
        rotated = np.roll(profile, -root)
        for is_minor, reference in ((False, MAJOR_PROFILE), (True, MINOR_PROFILE)):
            score = _correlation(rotated, reference)
            if score > best_score:
                second_best = best_score
                best_root, best_minor, best_score = root, is_minor, score
            elif score > second_best:
                second_best = score

    # La confianza es el margen sobre la segunda mejor hipotesis: una pieza
    # modulante o cromatica deja varias tonalidades casi empatadas, y conviene
    # que el cliente lo sepa para no afirmar una enarmonia dudosa.
    margin = max(0.0, best_score - second_best)
    confidence = float(min(1.0, margin * 4.0))
    return best_root, best_minor, confidence


def _correlation(a: np.ndarray, b: np.ndarray) -> float:
    """Correlacion de Pearson entre dos perfiles."""
    a_centered = a - a.mean()
    b_centered = b - b.mean()
    denom = float(np.linalg.norm(a_centered) * np.linalg.norm(b_centered))
    if denom <= 0:
        return 0.0
    return float(np.dot(a_centered, b_centered) / denom)
