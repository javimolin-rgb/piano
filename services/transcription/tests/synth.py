"""Sintetizador de piano para las pruebas.

Las pruebas de un detector de alturas no valen nada si se hacen con sinusoides
puras: el problema real no es encontrar una frecuencia, es decidir cuales de los
picos que hay en el espectro son notas y cuales son armonicos de otras notas. Por
eso aqui se sintetiza con serie armonica, inarmonicidad y decaimiento por parcial,
que es lo que confunde a un transcriptor de verdad.
"""

from __future__ import annotations

import numpy as np

#: Inarmonicidad tipica de una cuerda de piano en el registro medio.
INHARMONICITY = 2e-4
#: Constante de decaimiento del fundamental, en segundos. Los parciales altos se
#: apagan antes, segun `tau_k = DECAY / sqrt(k)`.
DECAY = 1.6
#: Numero de parciales sintetizados.
PARTIALS = 12


def note(
    midi: int,
    duration: float,
    sample_rate: int,
    amplitude: float = 0.3,
    release: float = 0.09,
) -> np.ndarray:
    """Una nota de piano sintetica.

    El apagador no es un adorno: al soltar la tecla el fieltro amortigua la
    cuerda en unos 90 ms, no la corta. Sin esa rampa la nota termina en un
    escalon, y un escalon es ruido de banda ancha; la ventana de analisis que cae
    sobre el corte reparte energia por todo el espectro y el transcriptor la lee
    como semitonos vecinos que nadie toco. Cuando esta funcion no tenia rampa de
    apagado, las pruebas acusaban al modelo de unos fantasmas que fabricaba la
    propia prueba.
    """
    f0 = 440.0 * 2.0 ** ((midi - 69) / 12.0)
    n = int(duration * sample_rate)
    t = np.arange(n) / sample_rate
    out = np.zeros(n)
    for k in range(1, PARTIALS + 1):
        fk = k * f0 * np.sqrt(1 + INHARMONICITY * k * k)
        if fk >= sample_rate / 2:
            break
        amp = 1.0 / k**1.2
        # En las notas mas graves la caja apenas radia el fundamental.
        if f0 < 65 and k == 1:
            amp *= 0.25
        out += amp * np.exp(-t / (DECAY / np.sqrt(k))) * np.sin(
            2 * np.pi * fk * t + (k * 2.4) % 6.28
        )
    peak = float(np.max(np.abs(out)))
    if peak > 0:
        out = out / peak * amplitude
    attack = max(1, int(0.004 * sample_rate))
    out[:attack] *= np.linspace(0, 1, attack)
    rel = min(len(out), max(1, int(release * sample_rate)))
    out[-rel:] *= np.exp(-np.linspace(0, 5, rel))
    return out


def mix(
    events: list[tuple[int, float, float]], total: float, sample_rate: int
) -> np.ndarray:
    """Mezcla `(midi, inicio, duracion)` en una sola senal."""
    signal = np.zeros(int(total * sample_rate))
    for midi, at, duration in events:
        start = int(at * sample_rate)
        x = note(midi, duration, sample_rate)
        end = min(len(signal), start + len(x))
        signal[start:end] += x[: end - start]
    peak = float(np.max(np.abs(signal)))
    return signal / peak * 0.9 if peak > 0.9 else signal
