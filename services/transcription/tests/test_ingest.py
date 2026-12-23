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
