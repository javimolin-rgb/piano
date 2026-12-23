"""Pruebas de la transformada de Q constante."""

from __future__ import annotations

import numpy as np
import pytest

from anything_piano.cqt import CQTKernel

SR = 22050


@pytest.fixture(scope="module")
def kernel():
    return CQTKernel(sample_rate=SR)


def test_q_es_el_que_pide_la_resolucion(kernel):
    """Q = 1/(2^(1/B)-1) es lo que hace que un bin cubra justo un bin."""
    expected = 1.0 / (2 ** (1.0 / kernel.bins_per_octave) - 1)
    assert kernel.q == pytest.approx(expected, rel=1e-9)


def test_tres_bins_por_semitono(kernel):
    assert kernel.bins_per_octave == 36
    assert kernel.bins_per_octave // 12 == 3


def test_el_nucleo_es_disperso(kernel):
    """Cada bin solo toca las frecuencias cercanas a la suya."""
    assert kernel.sparsity < 0.05


def test_ida_y_vuelta_de_bin_a_midi(kernel):
    for midi in (21.0, 37.5, 60.0, 108.0):
        assert kernel.bin_to_midi(kernel.midi_to_bin(midi)) == pytest.approx(midi, abs=1e-9)


def test_un_seno_cae_en_su_bin(kernel):
    """La prueba basica: un La4 de 440 Hz tiene que iluminar el bin del La4."""
    t = np.arange(int(2.0 * SR)) / SR
    cqt = kernel.transform(np.sin(2 * np.pi * 440.0 * t) * 0.5, 256)
    frame = cqt[cqt.shape[0] // 2]
    peak_midi = kernel.bin_to_midi(int(frame.argmax()))
    assert peak_midi == pytest.approx(69.0, abs=0.4)


def test_cubre_la_senal_entera(kernel):
    """El relleno centrado existe para que el primer y el ultimo segundo
    tambien se analicen; sin el, una pieza perdia su principio y su final."""
    hop = 256
    n = int(3.0 * SR)
    cqt = kernel.transform(np.random.default_rng(0).normal(0, 0.1, n), hop)
    assert cqt.shape[0] == pytest.approx(n // hop, abs=2)


def test_el_tope_de_ventana_deja_el_grave_a_cero(kernel):
    """Limite documentado, fijado por escrito para que se vea si cambia."""
    midi = 69 + 12 * np.log2(kernel.lowest_resolvable_hz / 440.0)
    assert midi == pytest.approx(37.0, abs=0.5)
