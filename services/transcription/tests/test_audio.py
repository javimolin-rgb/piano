"""Pruebas de carga y acondicionado del audio."""

from __future__ import annotations

import numpy as np
import pytest

from anything_piano.audio import TARGET_SAMPLE_RATE, frame_rms, normalize, resample


def test_frecuencia_objetivo():
    """22050 Hz basta: el parcial mas agudo que interesa es el Do8 (4186 Hz) y
    unos pocos armonicos suyos, muy por debajo de los 11025 Hz de Nyquist."""
    assert TARGET_SAMPLE_RATE == 22050


def test_normalize_usa_el_pico():
    """Por pico y no por sonoridad: lo que se quiere conservar son las
    diferencias de fuerza entre un piano y un forte, que alimentan la velocidad
    de cada nota. Normalizar por sonoridad las aplastaria.

    El destino no es 0 dBFS sino -1, para dejar un decibelio de margen y que un
    reescalado posterior no recorte.
    """
    x = np.array([0.1, -0.2, 0.05])
    peak = float(np.max(np.abs(normalize(x))))
    assert peak == pytest.approx(10 ** (-1.0 / 20.0), rel=1e-6)
    assert float(np.max(np.abs(normalize(x, headroom_db=-6.0)))) == pytest.approx(0.5011, rel=1e-3)


def test_normalize_no_divide_por_cero():
    assert np.all(normalize(np.zeros(16)) == 0)


def test_resample_conserva_la_duracion():
    t = np.arange(44100) / 44100
    out = resample(np.sin(2 * np.pi * 440 * t), 44100, 22050)
    assert len(out) == pytest.approx(22050, rel=0.01)


def test_resample_no_toca_lo_que_ya_esta_en_destino():
    x = np.linspace(-1, 1, 100)
    assert resample(x, 22050, 22050) is x or np.allclose(resample(x, 22050, 22050), x)


def test_frame_rms_sigue_la_envolvente():
    sr = 22050
    quiet = np.zeros(sr // 2)
    loud = np.sin(2 * np.pi * 440 * np.arange(sr // 2) / sr) * 0.8
    rms = frame_rms(np.concatenate([quiet, loud]), 512, 256)
    assert rms[2] < rms[-3]
