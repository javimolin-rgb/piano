"""Pruebas de la API HTTP.

Levantan el servidor de verdad en un puerto libre y le hablan por HTTP, en vez
de llamar a los manejadores a mano: lo que se quiere comprobar es el contrato que
ve el cliente -- rutas, codigos y forma del JSON -- y eso incluye el encaminado.
"""

from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request

import numpy as np
import pytest
import soundfile as sf

from anything_piano.server import serve

from .synth import mix

SR = 22050


@pytest.fixture(scope="module")
def base_url():
    httpd = serve(port=0)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}"
    httpd.shutdown()
    httpd.server_close()


@pytest.fixture(scope="module")
def wav_bytes(tmp_path_factory):
    path = tmp_path_factory.mktemp("audio") / "demo.wav"
    sf.write(path, mix([(60, 0.3, 0.6), (64, 1.0, 0.6), (67, 1.7, 0.8)], 3.0, SR), SR)
    return path.read_bytes()


def get(url):
    try:
        with urllib.request.urlopen(url, timeout=30) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as exc:
        # urllib trata 4xx como excepcion; aqui son respuestas que se prueban.
        return exc.code, json.loads(exc.read())


def post(url, body, headers=None):
    request = urllib.request.Request(url, data=body, headers=headers or {}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read())


def test_health(base_url):
    status, payload = get(f"{base_url}/health")
    assert status == 200
    assert payload["status"] == "ok"
    assert payload["model"]


def test_transcribe_devuelve_el_contrato_del_cliente(base_url, wav_bytes):
    """La forma del JSON es la que `buildSong` espera, sin traducir nada."""
    status, payload = post(f"{base_url}/transcribe", wav_bytes)
    assert status == 200
    assert set(payload) >= {"notes", "tempoBpm", "timeSignature", "keyRoot", "model"}
    assert [n["midi"] for n in payload["notes"]] == [60, 64, 67]
    assert payload["notes"][0]["onsetSec"] == pytest.approx(0.3, abs=0.05)


def test_cuerpo_vacio_es_peticion_invalida(base_url):
    status, payload = post(f"{base_url}/transcribe", b"")
    assert status == 400
    assert "error" in payload


def test_enlace_mal_formado_es_peticion_invalida(base_url):
    status, payload = post(
        f"{base_url}/transcribe-link", json.dumps({"url": "x"}).encode()
    )
    assert status == 400


def test_dominio_no_admitido(base_url):
    status, payload = post(
        f"{base_url}/transcribe-link",
        json.dumps({"source": "https://ejemplo.com/?x=youtube.com"}).encode(),
    )
    assert status == 400
    assert "ejemplo.com" in payload["error"]


def test_ruta_desconocida(base_url):
    status, _ = get(f"{base_url}/no-existe")
    assert status == 404


def test_modo_asincrono(base_url, wav_bytes):
    """Pedido con `Prefer: respond-async` responde 202 y un identificador.

    Modela como funciona el servicio real: transcribir lleva del orden de un
    minuto y ninguna peticion HTTP debe esperar tanto.
    """
    status, payload = post(
        f"{base_url}/transcribe", wav_bytes, {"Prefer": "respond-async"}
    )
    assert status == 202
    job_id = payload["id"]

    for _ in range(120):
        _, job = get(f"{base_url}/jobs/{job_id}")
        if job["state"] != "pending":
            break
        time.sleep(0.25)

    assert job["state"] == "done", job.get("error")
    assert [n["midi"] for n in job["result"]["notes"]] == [60, 64, 67]


def test_trabajo_inexistente(base_url):
    status, _ = get(f"{base_url}/jobs/noexiste")
    assert status == 404


# -- Llamadas desde el navegador -------------------------------------------
#
# La app corre en un puerto y el servicio en otro, asi que para el navegador son
# origenes distintos: sin las cabeceras que lo admiten, bloquea la llamada
# entera. Esto no se veia probando con `urllib`, que no aplica esa regla, y por
# eso el camino del navegador al servicio estuvo roto sin que ninguna prueba lo
# dijera.


def _cabeceras(url, headers, method="GET"):
    """Hace una peticion y devuelve `(codigo, cabeceras)`."""
    request = urllib.request.Request(url, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status, dict(response.headers)
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers)


def test_una_pagina_local_puede_llamar(base_url):
    code, headers = _cabeceras(f"{base_url}/health", {"Origin": "http://localhost:5173"})
    assert code == 200
    assert headers.get("Access-Control-Allow-Origin") == "http://localhost:5173"
    # Para que una cache intermedia no le sirva a un origen la respuesta de otro.
    assert "Origin" in (headers.get("Vary") or "")


def test_el_puerto_no_importa_mientras_sea_local(base_url):
    for origen in ("http://localhost:4173", "http://127.0.0.1:8080", "http://localhost"):
        _, headers = _cabeceras(f"{base_url}/health", {"Origin": origen})
        assert headers.get("Access-Control-Allow-Origin") == origen, origen


def test_una_pagina_de_internet_no_puede_llamar(base_url):
    """Escuchar en 127.0.0.1 no esconde el servicio.

    Cualquier pagina que el usuario tenga abierta puede llamar a 127.0.0.1. Si
    se admitiera cualquier origen, una pagina cualquiera podria hacer que su
    ordenador descargue y transcodifique lo que ella diga.
    """
    code, headers = _cabeceras(f"{base_url}/health", {"Origin": "https://ejemplo.com"})
    # La peticion se contesta -- en /health no hay nada que ocultar -- pero sin
    # el permiso, que es lo que hace que el navegador no se la entregue.
    assert code == 200
    assert "Access-Control-Allow-Origin" not in headers


def test_la_comprobacion_previa_del_navegador_se_contesta(base_url):
    """La dispara el propio navegador al ver `Content-Type: application/json`."""
    code, headers = _cabeceras(
        f"{base_url}/transcribe-link",
        {
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, prefer",
        },
        method="OPTIONS",
    )
    assert code == 204
    assert headers.get("Access-Control-Allow-Origin") == "http://localhost:5173"
    assert "POST" in headers.get("Access-Control-Allow-Methods", "")
    permitidas = headers.get("Access-Control-Allow-Headers", "").lower()
    # Las dos que manda la app; sin ellas el navegador corta antes de preguntar.
    assert "content-type" in permitidas and "prefer" in permitidas


def test_la_comprobacion_previa_de_un_origen_ajeno_se_rechaza(base_url):
    code, _ = _cabeceras(
        f"{base_url}/transcribe-link",
        {"Origin": "https://ejemplo.com", "Access-Control-Request-Method": "POST"},
        method="OPTIONS",
    )
    assert code == 403


def test_un_origen_extra_se_puede_admitir_a_proposito():
    """Para servir la app desde otro equipo de la red local."""
    httpd = serve(port=0, allow_origins=("http://mi-equipo:5173",))
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        url = f"http://127.0.0.1:{httpd.server_address[1]}/health"
        _, headers = _cabeceras(url, {"Origin": "http://mi-equipo:5173"})
        assert headers.get("Access-Control-Allow-Origin") == "http://mi-equipo:5173"
        _, otras = _cabeceras(url, {"Origin": "http://otro-equipo:5173"})
        assert "Access-Control-Allow-Origin" not in otras
    finally:
        httpd.shutdown()
        httpd.server_close()


# -- llave compartida ----------------------------------------------------


@pytest.fixture(scope="module")
def con_llave():
    """Un servidor con llave, como el que se publica en internet."""
    httpd = serve(port=0, token="secreta", allow_origins=("https://ejemplo.github.io",))
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}"
    httpd.shutdown()
    httpd.server_close()


def test_sin_llave_no_se_puede_transcribir(con_llave, wav_bytes):
    estado, cuerpo = post(f"{con_llave}/transcribe", wav_bytes)
    assert estado == 401
    assert "llave" in cuerpo["error"]


def test_una_llave_equivocada_tampoco(con_llave, wav_bytes):
    estado, _ = post(f"{con_llave}/transcribe", wav_bytes, {"Authorization": "Bearer otra"})
    assert estado == 401


def test_con_la_llave_correcta_transcribe(con_llave, wav_bytes):
    estado, cuerpo = post(
        f"{con_llave}/transcribe", wav_bytes, {"Authorization": "Bearer secreta"}
    )
    assert estado == 200
    assert cuerpo["notes"]


def test_la_salud_se_consulta_sin_llave(con_llave):
    # El hosting sondea esta ruta para saber si el contenedor vive, y la app la
    # usa para saber si hay servicio. Pedirle llave romperia las dos cosas.
    estado, cuerpo = get(f"{con_llave}/health")
    assert estado == 200
    assert cuerpo["status"] == "ok"


def test_consultar_un_trabajo_ajeno_pide_llave(con_llave):
    estado, _ = get(f"{con_llave}/jobs/cualquiera")
    assert estado == 401


def test_escuchar_fuera_sin_llave_se_rechaza():
    # El fallo que esto evita es silencioso: un servicio que descarga lo que le
    # digan, publicado sin llave, es un servicio de descargas gratis a nombre
    # de quien lo monto.
    with pytest.raises(ValueError, match="abierto"):
        serve(port=0, host="0.0.0.0")


def test_escuchar_fuera_con_llave_se_permite():
    httpd = serve(port=0, host="0.0.0.0", token="secreta")
    httpd.server_close()


def test_en_local_sigue_sin_hacer_falta_llave():
    # Quien clona el repositorio y lo arranca en su portatil no deberia tener
    # que inventarse una llave para nada.
    httpd = serve(port=0)
    httpd.server_close()


# -- avance de un trabajo ------------------------------------------------


def test_un_trabajo_cuenta_por_donde_va(base_url, wav_bytes):
    """Etapa y fraccion, no solo "pendiente".

    Una transcripcion de una pieza de tres minutos tarda minutos. Sin esto, el
    cliente solo sabe "pending" y ensena una palabra fija: indistinguible de
    algo colgado, que es el fallo que mas veces parece un fallo sin serlo.
    """
    estado, cuerpo = post(
        f"{base_url}/transcribe", wav_bytes, {"Prefer": "respond-async"}
    )
    assert estado == 202

    etapas = []
    for _ in range(120):
        _, job = get(f"{base_url}/jobs/{cuerpo['id']}")
        etapas.append((job["stage"], job["progress"]))
        if job["state"] in ("done", "failed"):
            break
        time.sleep(0.1)

    assert job["state"] == "done", job.get("error")
    assert etapas[-1] == ("Listo", 1.0)
    fracciones = [p for _, p in etapas]
    assert fracciones == sorted(fracciones), "el avance no puede retroceder"
    assert {e for e, _ in etapas} & {"En cola", "Analizando", "Listo"}


def test_un_trabajo_que_falla_lo_dice(base_url):
    estado, cuerpo = post(
        f"{base_url}/transcribe-link",
        json.dumps({"source": "/no/existe/esto.wav"}).encode(),
        {"Content-Type": "application/json", "Prefer": "respond-async"},
    )
    assert estado == 202
    for _ in range(60):
        _, job = get(f"{base_url}/jobs/{cuerpo['id']}")
        if job["state"] in ("done", "failed"):
            break
        time.sleep(0.1)
    assert job["state"] == "failed"
    assert job["error"]
