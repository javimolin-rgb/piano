"""Pruebas de precision del transcriptor.

Son las pruebas que mas importan de todo el servicio. Lo que se mide aqui no es
que el codigo corra, es que la nota que sale sea la nota que entro: de eso
depende que el modo espera pida la tecla correcta, y una nota inventada es peor
que una nota perdida, porque deja al alumno pulsando una tecla que la cancion
nunca tuvo.

Cada caso declara las notas sintetizadas y comprueba dos cosas por separado:
que no sobre ninguna (falsos positivos) y que no falte ninguna (falsos
negativos), con una tolerancia de ataque generosa pero no muda.
"""

from __future__ import annotations

import pytest

from anything_piano import transcribe
from anything_piano.audio import TARGET_SAMPLE_RATE as SR

from .synth import mix

#: Tolerancia al emparejar una nota detectada con la que se sintetizo. 80 ms es
#: holgado a proposito: lo que se prueba aqui es la identidad de la nota, y la
#: precision del ataque se mide aparte en `test_onset_precision`.
MATCH_SEC = 0.08


def run(events, total):
    """Transcribe y devuelve `(sobran, faltan, errores_de_ataque_ms)`."""
    result = transcribe(mix(events, total, SR), sample_rate=SR)
    want = sorted((m, at) for m, at, _ in events)
    got = sorted((n.midi, n.onsetSec) for n in result.notes)

    def pairs(a, b):
        return [x for x in a if not any(x[0] == y[0] and abs(x[1] - y[1]) < MATCH_SEC for y in b)]

    errors = [
        abs(g[1] - w[1]) * 1000
        for w in want
        for g in got
        if g[0] == w[0] and abs(g[1] - w[1]) < MATCH_SEC
    ]
    return pairs(got, want), pairs(want, got), errors


CASES = {
    "melodia de nueve notas": (
        [(m, 0.25 + i * 0.5, 0.45) for i, m in enumerate([60, 62, 64, 65, 67, 65, 64, 62, 60])],
        5.25,
    ),
    "acorde de Do mayor": ([(m, 0.3, 1.2) for m in (60, 64, 67)], 2.0),
    "escala de ocho notas": ([(60 + i, 0.3 + i * 0.35, 0.3) for i in range(8)], 3.7),
    "cadencia I-IV-V-I": (
        [
            (m, 0.3 + j * 0.8, 0.7)
            for j, chord in enumerate([[60, 64, 67], [65, 69, 72], [67, 71, 74], [60, 64, 67]])
            for m in chord
        ],
        3.9,
    ),
    "dos manos, tres voces": (
        [
            (m, 0.3 + j * 0.6, 0.55)
            for j, chord in enumerate([[48, 55, 64], [50, 57, 65], [52, 59, 67]])
            for m in chord
        ],
        2.9,
    ),
    "pasaje rapido de doce notas": (
        [
            (60 + [0, 2, 4, 5, 7, 9, 11, 12, 11, 9, 7, 5][i], 0.3 + i * 0.14, 0.12)
            for i in range(12)
        ],
        2.58,
    ),
}


@pytest.mark.parametrize("name", list(CASES))
def test_sin_notas_inventadas_ni_perdidas(name):
    events, total = CASES[name]
    extra, missing, _ = run(events, total)
    assert extra == [], f"{name}: notas inventadas {extra}"
    assert missing == [], f"{name}: notas perdidas {missing}"


def test_onset_precision():
    """El ataque debe caer dentro de la ventana 'perfecta' del motor.

    El motor de practica considera perfecto un desfase de 50 ms, asi que el error
    de transcripcion tiene que quedar claramente por debajo para que el margen se
    lo lleve entero el alumno y no el transcriptor.
    """
    events, total = CASES["pasaje rapido de doce notas"]
    _, _, errors = run(events, total)
    assert errors, "no hubo ninguna nota emparejada"
    assert max(errors) < 30, f"error de ataque maximo {max(errors):.0f} ms"


def test_segunda_menor_sobrevive():
    """Dos semitonos tocados a la vez son dos notas, no el faldon de una.

    Es el contrapeso del filtro antifaldon: ese filtro descarta el semitono que
    esta dominado por su vecino, y hay que comprobar que no se lleva por delante
    un intervalo que de verdad se toca.
    """
    extra, missing, _ = run([(m, 0.3, 1.2) for m in (60, 61)], 2.0)
    assert extra == [] and missing == []


def test_octava_real_sobrevive():
    """Do3 y Do4 juntos son dos notas.

    El caso que separa un cancelador de armonicos bueno de uno malo: todos los
    parciales pares del Do3 caen justo encima de los del Do4, asi que un
    cancelador ingenuo borra el Do4 entero. Sobrevive porque la ganancia se
    estima con la mediana y el excedente de los pares delata a la octava.
    """
    extra, missing, _ = run([(m, 0.3, 1.2) for m in (48, 60)], 2.0)
    assert extra == [] and missing == []


def test_silencio_no_produce_notas():
    """El silencio no inventa nada.

    Importa porque casi todo el criterio del modelo es relativo al fotograma, y
    medido contra si mismo el ruido de fondo sale sobresaliente. El suelo
    absoluto de audibilidad es lo que lo impide.
    """
    import numpy as np

    rng = np.random.default_rng(7)
    quiet = rng.normal(0, 1e-4, int(2.0 * SR))
    assert transcribe(quiet, sample_rate=SR).notes == []


@pytest.mark.parametrize("midi", [37, 43, 48, 55, 60, 67, 72, 84])
def test_tecla_suelta_en_el_rango_util(midi):
    """Cada tecla sola, de Do#2 para arriba, se identifica exactamente."""
    result = transcribe(mix([(midi, 0.3, 1.2)], 2.0, SR), sample_rate=SR)
    assert [n.midi for n in result.notes] == [midi]


@pytest.mark.parametrize("midi", [21, 28, 36])
def test_limite_conocido_del_registro_mas_grave(midi):
    """Las 16 teclas mas graves se detectan una octava alta. Es sabido.

    Esta prueba no celebra un acierto: fija por escrito un limite real para que
    se vea si cambia. Con el tope de ventana de la CQT en 16384, los bins por
    debajo de 69 Hz (MIDI 37) valen cero por construccion, asi que de La0 a Do2
    no hay fundamental que medir y el modelo informa del 2o parcial, que es la
    octava de encima. No es distinguible: quien toca Do2 y quien toca Do3 dejan
    la misma huella por encima del piso, asi que no hay informacion con la que
    acertar, ni descartandola se gana nada.

    Se arregla con el modelo entrenado (`OnsetsAndFramesModel`), que aprende el
    registro grave por el patron de armonicos en vez de exigir el fundamental.
    Subir el tope de ventana no sirve: se midio, y empeora el resto.
    """
    result = transcribe(mix([(midi, 0.3, 1.2)], 2.0, SR), sample_rate=SR)
    detected = [n.midi for n in result.notes]
    assert midi not in detected
    assert any(d >= 37 for d in detected), "deberia informar al menos del 2o parcial"
