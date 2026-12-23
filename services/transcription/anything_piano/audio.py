"""Carga y preparacion del audio.

Todo lo que entra al pipeline queda normalizado a mono, a una frecuencia de
muestreo fija y con la amplitud ajustada, para que el resto del codigo no tenga
que preguntarse de donde vino la senal.
"""

from __future__ import annotations

import wave
from pathlib import Path

import numpy as np
from scipy import signal as sps

#: Frecuencia de muestreo interna.
#:
#: 22050 Hz basta: el parcial mas agudo que interesa es el del Do8 (4186 Hz) y
#: unos pocos de sus armonicos, muy por debajo del Nyquist de 11025 Hz. Bajar de
#: 44100 a 22050 reduce a la mitad el coste de todas las FFT del pipeline sin
#: perder nada util, que es lo que permite transcribir una cancion de tres
#: minutos en el orden de un minuto.
TARGET_SAMPLE_RATE = 22050


def load_audio(path: str | Path, target_sr: int = TARGET_SAMPLE_RATE) -> tuple[np.ndarray, int]:
    """Carga un archivo de audio como mono normalizado.

    Usa soundfile si esta disponible (cubre WAV, FLAC, OGG y, segun la version
    de libsndfile, MP3); si no, recurre al modulo `wave` de la biblioteca
    estandar, que solo lee WAV PCM. El segundo camino existe para que el
    servicio arranque en un entorno minimo sin dependencias nativas.
    """
    path = Path(path)
    try:
        import soundfile as sf

        data, sr = sf.read(str(path), always_2d=True, dtype="float64")
        mono = data.mean(axis=1)
    except Exception:
        mono, sr = _load_wav_stdlib(path)

    return resample(mono, sr, target_sr), target_sr


def _load_wav_stdlib(path: Path) -> tuple[np.ndarray, int]:
    """Lectura de WAV PCM sin dependencias nativas."""
    with wave.open(str(path), "rb") as wav:
        channels = wav.getnchannels()
        width = wav.getsampwidth()
        sr = wav.getframerate()
        raw = wav.readframes(wav.getnframes())

    dtype = {1: np.uint8, 2: np.int16, 4: np.int32}.get(width)
    if dtype is None:
        raise ValueError(f"profundidad de {width * 8} bits no soportada")

    samples = np.frombuffer(raw, dtype=dtype).astype(np.float64)
    if width == 1:
        samples = (samples - 128) / 128.0
    else:
        samples /= float(2 ** (8 * width - 1))

    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1)
    return samples, sr


def resample(signal_in: np.ndarray, source_sr: int, target_sr: int) -> np.ndarray:
    """Remuestrea usando una razon racional.

    `resample_poly` filtra y diezma en una sola pasada polifasica, que es
    bastante mas rapido y de mejor calidad que interpolar y luego filtrar.
    """
    if source_sr == target_sr or len(signal_in) == 0:
        return np.asarray(signal_in, dtype=np.float64)
    gcd = np.gcd(int(source_sr), int(target_sr))
    return sps.resample_poly(signal_in, target_sr // gcd, source_sr // gcd)


def normalize(signal_in: np.ndarray, headroom_db: float = -1.0) -> np.ndarray:
    """Escala al pico indicado, en dBFS.

    Normalizar por pico y no por sonoridad es intencionado: lo que el detector
    necesita es un rango dinamico predecible, y una normalizacion por sonoridad
    comprimiria las diferencias entre piano y forte, que son justo las que
    alimentan la estimacion de velocity.
    """
    peak = float(np.max(np.abs(signal_in))) if len(signal_in) else 0.0
    if peak <= 0:
        return np.asarray(signal_in, dtype=np.float64)
    target = 10.0 ** (headroom_db / 20.0)
    return np.asarray(signal_in, dtype=np.float64) * (target / peak)


def frame_rms(signal_in: np.ndarray, frame_size: int, hop_size: int) -> np.ndarray:
    """Energia RMS por fotograma, para localizar silencio."""
    n_frames = max(1, 1 + (len(signal_in) - frame_size) // hop_size)
    out = np.zeros(n_frames)
    for i in range(n_frames):
        frame = signal_in[i * hop_size : i * hop_size + frame_size]
        out[i] = float(np.sqrt(np.mean(frame**2))) if len(frame) else 0.0
    return out
