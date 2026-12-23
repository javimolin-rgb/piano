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
