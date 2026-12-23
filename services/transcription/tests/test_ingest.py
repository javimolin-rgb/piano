"""Pruebas de la importacion de fuentes."""

from __future__ import annotations

import pytest

from anything_piano.ingest import IngestError, SourceKind, classify, resolve


@pytest.mark.parametrize(
    "url,kind",
    [
        ("https://www.youtube.com/watch?v=abc", SourceKind.YOUTUBE),
        ("https://youtu.be/abc", SourceKind.YOUTUBE),
        ("https://music.youtube.com/watch?v=abc", SourceKind.YOUTUBE),
        ("https://vm.tiktok.com/XYZ/", SourceKind.TIKTOK),
        ("https://www.tiktok.com/@u/video/1", SourceKind.TIKTOK),
        ("https://www.instagram.com/reel/abc/", SourceKind.INSTAGRAM),
    ],
)
def test_reconoce_las_plataformas(url, kind):
    assert classify(url).kind is kind


def test_el_dominio_se_compara_entero_no_por_subcadena():
    """Buscar "youtube" dentro de la URL daria por bueno un dominio ajeno.

    No es rebuscado: una URL lleva parametros de consulta que el usuario
    controla, asi que cualquiera podria colar el nombre de una plataforma dentro
    de un enlace que apunta a otro sitio. Se compara contra el host.
    """
    with pytest.raises(IngestError, match="ejemplo.com"):
        classify("https://ejemplo.com/?x=youtube.com")


def test_spotify_no_es_una_fuente():
    """Es lo primero que la gente supone, y no puede ser.

    La API de Spotify no entrega el audio, solo metadatos y fragmentos de
    treinta segundos, asi que ningun servicio de este tipo puede transcribir
    desde ahi. La app real tampoco lo ofrece.
    """
    with pytest.raises(IngestError):
        classify("https://open.spotify.com/track/abc")


def test_rechaza_formatos_que_no_son_audio():
    with pytest.raises(IngestError, match="formato"):
        classify("cancion.txt")


def test_rechaza_una_fuente_vacia():
    with pytest.raises(IngestError):
        classify("   ")


def test_archivo_que_no_existe():
    with pytest.raises(IngestError, match="no existe"):
        classify("/no/existe/cancion.mp3")


def test_archivo_de_audio_real(tmp_path):
    import soundfile as sf

    from .synth import mix

    path = tmp_path / "demo.wav"
    sf.write(path, mix([(60, 0.3, 0.6)], 1.5, 22050), 22050)
    source = classify(str(path))
    assert source.kind is SourceKind.AUDIO_UPLOAD
    assert not source.is_link

    signal, same = resolve(str(path))
    assert same.kind is SourceKind.AUDIO_UPLOAD
    assert signal.ndim == 1 and len(signal) > 0


def test_un_enlace_sin_descargador_falla_diciendolo(monkeypatch):
    """Sin `yt-dlp` el servicio avisa en vez de devolver audio vacio.

    Devolver silencio seria peor que fallar: una transcripcion vacia parece un
    fallo del modelo y manda a quien la lea a mirar al sitio equivocado.
    """
    monkeypatch.setattr("anything_piano.ingest.shutil.which", lambda _: None)
    with pytest.raises(IngestError, match="yt-dlp"):
        resolve("https://www.youtube.com/watch?v=abc")


# -- Buscar por nombre en vez de pegar un enlace ----------------------------


def _descargador_falso(tmp_path, titulo="Clair de Lune - Walter Gieseking"):
    """Un `yt-dlp` de mentira: escribe un wav, anuncia un titulo y apunta sus
    argumentos.

    Permite probar el camino de la busqueda entero -- clasificacion, que se le
    pide al programa, titulo devuelto -- sin salir a internet ni depender de
    que un video siga existiendo manana.
    """
    import sys

    import numpy as np
    import soundfile as sf

    muestra = tmp_path / "muestra.wav"
    sf.write(muestra, np.zeros(2048, dtype="float32"), 22050)

    guion = tmp_path / "fingido.py"
    guion.write_text(
        "import pathlib, shutil, sys\n"
        f"print({titulo!r})\n"
        f"pathlib.Path({str(tmp_path / 'argv.txt')!r}).write_text(chr(10).join(sys.argv[1:]))\n"
        "destino = sys.argv[sys.argv.index('--output') + 1].replace('%(ext)s', 'wav')\n"
        f"shutil.copy({str(muestra)!r}, destino)\n"
    )

    envoltorio = tmp_path / "ytdlp"
    envoltorio.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{guion}" "$@"\n')
    envoltorio.chmod(0o755)
    return envoltorio


def test_una_busqueda_se_clasifica_como_busqueda():
    s = classify("ytsearch:Clair de Lune Walter Gieseking")
    assert s.kind is SourceKind.YOUTUBE
    assert s.is_search and s.is_link
    assert s.query == "Clair de Lune Walter Gieseking"


def test_una_busqueda_vacia_se_rechaza():
    with pytest.raises(IngestError, match="vacia"):
        classify("ytsearch:   ")


def test_un_enlace_normal_no_es_una_busqueda():
    s = classify("https://www.youtube.com/watch?v=abc")
    assert s.is_search is False
    assert s.query is None


def test_una_busqueda_pide_un_solo_resultado(tmp_path):
    """Pedir mas seria descargar varios videos para tirar todos menos uno."""
    descargador = _descargador_falso(tmp_path)
    resolve("ytsearch:Clair de Lune", downloader=str(descargador))

    argv = (tmp_path / "argv.txt").read_text().splitlines()
    assert "ytsearch1:Clair de Lune" in argv
    assert not any(a.startswith("ytsearch:") for a in argv), argv


def test_un_enlace_se_le_pasa_tal_cual(tmp_path):
    descargador = _descargador_falso(tmp_path)
    resolve("https://www.youtube.com/watch?v=abc", downloader=str(descargador))
    assert "https://www.youtube.com/watch?v=abc" in (tmp_path / "argv.txt").read_text().splitlines()


def test_una_busqueda_devuelve_el_titulo_de_lo_que_trajo(tmp_path):
    """El usuario no eligio el video: lo eligio el buscador quedandose con el
    primero. Saber cual es la diferencia entre comprobarlo y adivinarlo.
    """
    descargador = _descargador_falso(tmp_path)
    signal, fuente = resolve("ytsearch:Clair de Lune", downloader=str(descargador))
    assert fuente.resolved_title == "Clair de Lune - Walter Gieseking"
    assert fuente.query == "Clair de Lune"
    assert signal.ndim == 1 and len(signal) > 0
