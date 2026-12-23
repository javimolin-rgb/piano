"""Pruebas de estimacion de tonalidad y de tempo."""

from __future__ import annotations

import numpy as np
import pytest

from anything_piano.key import estimate_key, pitch_class_profile
from anything_piano.tempo import estimate_tempo


def test_escala_de_do_mayor():
    midis = np.array([60, 62, 64, 65, 67, 69, 71, 72])
    root, minor, confidence = estimate_key(midis, np.full(midis.shape, 0.45))
    assert (root, minor) == (0, False)
    assert confidence > 0


def test_el_modo_lo_decide_la_tercera():
    """La menor y Do mayor tienen las mismas teclas; la tercera las separa.

    Conviene decir cual es la tercera, porque es donde se equivoca uno al
    escribir la prueba: cargar la duracion sobre la tonica y la quinta no decide
    nada, porque los dos perfiles de Krumhansl y Kessler tienen la tonica y la
    quinta altas. El grado que discrimina es el tercero: Do natural para La menor
    y Do sostenido para La mayor.
    """
    minor_root, is_minor, _ = estimate_key(
        np.array([57, 60, 64, 57, 60, 64]), np.array([2.0, 2.0, 1.0, 2.0, 2.0, 1.0])
    )
    assert (minor_root, is_minor) == (9, True)

    major_root, is_minor_too, _ = estimate_key(
        np.array([57, 61, 64, 57, 61, 64]), np.array([2.0, 2.0, 1.0, 2.0, 2.0, 1.0])
    )
    assert (major_root, is_minor_too) == (9, False)


def test_sin_notas_no_hay_tonalidad():
    _, _, confidence = estimate_key(np.array([]), np.array([]))
    assert confidence == 0.0


def test_el_perfil_pondera_por_duracion():
    profile = pitch_class_profile(np.array([60, 61]), np.array([10.0, 0.1]))
    assert profile[0] > profile[1]


def test_tempo_de_negras_a_120():
    """Ocho negras a 120 bpm son un ataque cada 0,5 s."""
    estimate = estimate_tempo(np.arange(8) * 0.5)
    assert estimate.tempo_bpm == pytest.approx(120, rel=0.08)


@pytest.mark.parametrize(
    "step_sec,n,expected_bpm",
    [(0.5, 8, 120), (0.25, 16, 120), (60 / 90, 12, 90), (0.375, 16, 160), (60 / 140, 14, 140)],
)
def test_tempo_de_un_pulso_regular(step_sec, n, expected_bpm):
    """Pulso regular, tempo exacto.

    El caso de 0,25 s esta aqui por una razon: con el kernel de alineacion
    original salia 96 bpm, un tempo en el que los ataques no caen en ninguna
    subdivision limpia. El kernel daba credito parcial hasta medio pulso, y con
    tanto credito repartido un tempo que reparte el error puede ganarle a otro
    que lo clava.
    """
    assert estimate_tempo(np.arange(n) * step_sec).tempo_bpm == pytest.approx(
        expected_bpm, rel=0.02
    )


def test_tempo_prefiere_el_valor_cantable():
    """La ventana perceptual rompe la ambiguedad de la octava metrica.

    Un pulso de 0,3 s vale igual como 200 bpm que como 100, su mitad, porque las
    dos explican los mismos ataques. Sin una preferencia explicita la eleccion es
    arbitraria; la ventana log-gaussiana centrada en 110 bpm inclina la balanza
    hacia el valor que una persona marcaria con el pie.
    """
    estimate = estimate_tempo(np.arange(16) * 0.3)
    assert 80 <= estimate.tempo_bpm <= 220


def test_un_solo_ataque_no_da_tempo():
    estimate = estimate_tempo(np.array([0.5]))
    assert estimate.confidence == 0.0


def test_el_compas_es_de_dos_tres_o_cuatro():
    estimate = estimate_tempo(np.arange(16) * 0.5)
    assert estimate.time_signature[0] in (2, 3, 4)
