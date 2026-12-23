"""Pruebas del contrato de datos entre el servicio y la aplicacion."""

from __future__ import annotations

import json

import pytest

from anything_piano.schema import NoteEvent, TranscriptionResult


def note(**over):
    base = dict(midi=60, onsetSec=0.0, offsetSec=1.0, velocity=80, confidence=0.9)
    return NoteEvent(**{**base, **over})


def test_los_campos_van_en_camelCase():
    """A proposito: el JSON lo consume `buildSong` en TypeScript tal cual, sin
    una capa de traduccion en medio que solo podria introducir erratas."""
    payload = _result().to_dict()
    assert set(payload) >= {
        "notes", "tempoBpm", "timeSignature", "downbeatOffsetSec",
        "keyRoot", "keyIsMinor", "sustainPedal", "model",
    }
    assert set(payload["notes"][0]) == {
        "midi", "onsetSec", "offsetSec", "velocity", "confidence",
    }


@pytest.mark.parametrize(
    "over",
    [
        {"midi": 20},
        {"midi": 109},
        {"onsetSec": 1.0, "offsetSec": 0.5},
        {"onsetSec": -1.0},
    ],
)
def test_rechaza_notas_imposibles(over):
    """Validar en el constructor y no mas tarde: una nota fuera del piano o que
    acaba antes de empezar es un error de programacion, y cuanto mas cerca del
    sitio que la creo reviente, mas barato sale encontrarlo."""
    with pytest.raises(ValueError):
        note(**over)


def test_velocity_y_confianza_se_recortan_en_vez_de_reventar():
    """Son salidas continuas de un modelo, no datos que alguien teclea.

    Un 0,97 que se va a 1,02 por un redondeo no es un fallo de programacion que
    convenga hacer estallar; lo sensato es recortarlo al rango valido. En cambio
    un MIDI fuera del piano o una nota que acaba antes de empezar si son fallos,
    y por eso esos si levantan excepcion.
    """
    assert note(velocity=0).velocity == 1
    assert note(velocity=300).velocity == 127
    assert note(confidence=-0.5).confidence == 0.0
    assert note(confidence=1.5).confidence == 1.0


def test_acepta_los_extremos_del_piano():
    for midi in (21, 108):
        note(midi=midi)


def test_duracion_de_la_nota():
    assert note(onsetSec=0.5, offsetSec=1.25).duration_sec == pytest.approx(0.75)


def _result():
    return TranscriptionResult(
        notes=[note()],
        tempoBpm=120.0,
        timeSignature=(4, 4),
        downbeatOffsetSec=0.0,
        keyRoot=0,
        keyIsMinor=False,
        model="prueba",
    )


def test_el_resultado_serializa_entero():
    result = _result()
    payload = json.loads(result.to_json())
    assert payload["tempoBpm"] == 120.0
    assert len(payload["notes"]) == 1
    assert payload["notes"][0]["midi"] == 60
    assert payload["timeSignature"] == [4, 4], "las tuplas van como listas en JSON"
    assert isinstance(result.summary(), str) and result.summary()


def test_sin_notas_el_resumen_lo_dice():
    empty = TranscriptionResult(
        notes=[], tempoBpm=0.0, timeSignature=(4, 4), downbeatOffsetSec=0.0,
        keyRoot=0, keyIsMinor=False,
    )
    assert empty.summary() == "sin notas"
    assert empty.duration_sec == 0.0
