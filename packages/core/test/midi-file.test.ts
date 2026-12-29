import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { parseMidiFile, MidiFileError } from "../dist/midi-file.js";

/**
 * Los ficheros de prueba se construyen byte a byte aqui mismo.
 *
 * Podrian ser ficheros adjuntos, pero escribirlos a mano documenta el formato
 * justo donde se lee, y sobre todo permite fabricar los casos que ninguna
 * libreria genera por su cuenta: el estado heredado, una nota sin soltar o una
 * division SMPTE. Se comprobo ademas, contra `mido`, que lo que saca el lector
 * de ficheros normales coincide nota por nota.
 */

/** Cantidad de longitud variable, como las usa el formato para los tiempos. */
function vlq(n: number): number[] {
  const out = [n & 0x7f];
  let resto = n >> 7;
  while (resto > 0) {
    out.unshift((resto & 0x7f) | 0x80);
    resto >>= 7;
  }
  return out;
}

function u32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function pista(eventos: number[][]): number[] {
  const cuerpo = [...eventos.flat(), ...vlq(0), 0xff, 0x2f, 0x00];
  return [0x4d, 0x54, 0x72, 0x6b, ...u32(cuerpo.length), ...cuerpo];
}

function cabecera(formato: number, nPistas: number, division: number[]): number[] {
  return [0x4d, 0x54, 0x68, 0x64, ...u32(6), 0, formato, 0, nPistas, ...division];
}

/** Meta de tempo: microsegundos por negra. 500000 son 120 bpm. */
function tempo(us: number): number[] {
  return [...vlq(0), 0xff, 0x51, 0x03, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff];
}

const fichero = (bytes: number[]): Uint8Array => new Uint8Array(bytes);

describe("leer un fichero MIDI", () => {
  test("notas, tempo y velocidades de un fichero normal", () => {
    const eventos = [tempo(500_000)];
    for (const [i, midi] of [60, 64, 67].entries()) {
      eventos.push([...vlq(i === 0 ? 0 : 0), 0x90, midi, 70 + i * 5]);
      eventos.push([...vlq(480), 0x80, midi, 0]);
    }
    const r = parseMidiFile(fichero([...cabecera(0, 1, [1, 0xe0]), ...pista(eventos)]));

    assert.equal(r.transcription.tempoBpm, 120);
    assert.equal(r.transcription.notes.length, 3);
    assert.deepEqual(
      r.transcription.notes.map((n) => n.midi),
      [60, 64, 67],
    );
    assert.deepEqual(
      r.transcription.notes.map((n) => n.velocity),
      [70, 75, 80],
    );
    // A 120 bpm una negra son 0,5 s, y van una detras de otra.
    assert.equal(r.transcription.notes[0]!.onsetSec, 0);
    assert.ok(Math.abs(r.transcription.notes[1]!.onsetSec - 0.5) < 1e-9);
    // Un MIDI no estima: la nota es la que pone el fichero.
    assert.ok(r.transcription.notes.every((n) => n.confidence === 1));
  });

  /**
   * Un evento puede omitir su byte de estado y reusar el del anterior. Es
   * comunisimo en pasajes rapidos, y sin tratarlo el fichero se lee como basura
   * desde la primera nota, no desde donde aparece.
   */
  test("estado heredado: eventos que omiten su byte de estado", () => {
    const eventos = [
      tempo(500_000),
      [...vlq(0), 0x90, 60, 80],
      [...vlq(240), 60, 0],
      [...vlq(0), 64, 85],
      [...vlq(240), 64, 0],
    ];
    const r = parseMidiFile(fichero([...cabecera(0, 1, [1, 0xe0]), ...pista(eventos)]));
    assert.deepEqual(
      r.transcription.notes.map((n) => [n.midi, n.velocity]),
      [
        [60, 80],
        [64, 85],
      ],
    );
  });

  test("una nota sin soltar se cierra al final de la pista", () => {
    const eventos = [tempo(500_000), [...vlq(0), 0x90, 72, 100], [...vlq(960), 0xb0, 7, 64]];
    const r = parseMidiFile(fichero([...cabecera(0, 1, [1, 0xe0]), ...pista(eventos)]));
    assert.equal(r.transcription.notes.length, 1);
    assert.ok(Math.abs(r.transcription.notes[0]!.offsetSec - 1) < 1e-9);
  });

  test("la misma tecla pulsada dos veces antes de soltarla da dos notas", () => {
    const eventos = [
      tempo(500_000),
      [...vlq(0), 0x90, 60, 70],
      [...vlq(240), 0x90, 60, 90],
      [...vlq(240), 0x80, 60, 0],
      [...vlq(240), 0x80, 60, 0],
    ];
    const r = parseMidiFile(fichero([...cabecera(0, 1, [1, 0xe0]), ...pista(eventos)]));
    assert.deepEqual(
      r.transcription.notes.map((n) => n.velocity),
      [70, 90],
    );
  });

  test("la percusion del canal 10 no cuenta como piano", () => {
    const eventos = [
      tempo(500_000),
      [...vlq(0), 0x99, 36, 100],
      [...vlq(240), 0x89, 36, 0],
      [...vlq(0), 0x90, 60, 80],
      [...vlq(240), 0x80, 60, 0],
    ];
    const r = parseMidiFile(fichero([...cabecera(0, 1, [1, 0xe0]), ...pista(eventos)]));
    assert.deepEqual(
      r.transcription.notes.map((n) => n.midi),
      [60],
    );
  });

  test("los cambios de tempo mueven las notas que vienen despues", () => {
    const eventos = [
      tempo(1_000_000), // 60 bpm
      [...vlq(0), 0x90, 60, 90],
      [...vlq(480), 0x80, 60, 0],
      [...vlq(0), 0xff, 0x51, 0x03, 0x05, 0x16, 0x15], // 333333 us = 180 bpm
      [...vlq(0), 0x90, 62, 90],
      [...vlq(480), 0x80, 62, 0],
    ];
    const r = parseMidiFile(fichero([...cabecera(0, 1, [1, 0xe0]), ...pista(eventos)]));
    const [una, dos] = r.transcription.notes;
    // La primera negra dura 1 s a 60 bpm; la segunda, un tercio a 180.
    assert.ok(Math.abs(una!.offsetSec - una!.onsetSec - 1) < 1e-6);
    assert.ok(Math.abs(dos!.offsetSec - dos!.onsetSec - 1 / 3) < 1e-6);
  });

  test("la armadura del fichero se respeta en vez de estimarla", () => {
    // Tres sostenidos y modo menor: fa sostenido menor.
    const eventos = [
      tempo(500_000),
      [...vlq(0), 0xff, 0x59, 0x02, 0x03, 0x01],
      [...vlq(0), 0x90, 66, 80],
      [...vlq(480), 0x80, 66, 0],
    ];
    const r = parseMidiFile(fichero([...cabecera(0, 1, [1, 0xe0]), ...pista(eventos)]));
    assert.equal(r.transcription.keyIsMinor, true);
    assert.equal(r.transcription.keyRoot, 6);
  });

  test("el pedal de resonancia se lee como intervalos", () => {
    const eventos = [
      tempo(500_000),
      [...vlq(0), 0xb0, 64, 127],
      [...vlq(0), 0x90, 60, 80],
      [...vlq(480), 0x80, 60, 0],
      [...vlq(0), 0xb0, 64, 0],
    ];
    const r = parseMidiFile(fichero([...cabecera(0, 1, [1, 0xe0]), ...pista(eventos)]));
    assert.equal(r.transcription.sustainPedal.length, 1);
    assert.ok(Math.abs(r.transcription.sustainPedal[0]![1] - 0.5) < 1e-9);
  });

  test("division SMPTE en vez de ticks por negra", () => {
    // -25 fps y 40 ticks por fotograma: mil ticks por segundo.
    const eventos = [[...vlq(0), 0x90, 60, 80], [...vlq(500), 0x80, 60, 0]];
    const r = parseMidiFile(fichero([...cabecera(0, 1, [0xe7, 40]), ...pista(eventos)]));
    assert.ok(Math.abs(r.transcription.notes[0]!.offsetSec - 0.5) < 1e-6);
  });

  test("el nombre de la pista se usa como titulo", () => {
    const nombre = [...vlq(0), 0xff, 0x03, 4, 0x4d, 0x69, 0x6f, 0x21];
    const eventos = [tempo(500_000), nombre, [...vlq(0), 0x90, 60, 80], [...vlq(480), 0x80, 60, 0]];
    const r = parseMidiFile(fichero([...cabecera(0, 1, [1, 0xe0]), ...pista(eventos)]));
    assert.equal(r.info.nombre, "Mio!");
  });

  describe("ficheros que no valen", () => {
    test("algo que no es un MIDI se rechaza con un motivo", () => {
      assert.throws(
        () => parseMidiFile(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])),
        (e: unknown) => e instanceof MidiFileError && /MThd/.test((e as Error).message),
      );
    });

    test("un fichero cortado a la mitad no rompe el lector", () => {
      const entero = [...cabecera(0, 1, [1, 0xe0]), ...pista([tempo(500_000)])];
      assert.throws(
        () => parseMidiFile(new Uint8Array(entero.slice(0, 11))),
        (e: unknown) => e instanceof MidiFileError,
      );
    });

    test("un MIDI sin notas de piano lo dice en vez de dar una cancion vacia", () => {
      const eventos = [tempo(500_000), [...vlq(0), 0x99, 36, 100], [...vlq(240), 0x89, 36, 0]];
      assert.throws(
        () => parseMidiFile(fichero([...cabecera(0, 1, [1, 0xe0]), ...pista(eventos)])),
        (e: unknown) => e instanceof MidiFileError && /nota/.test((e as Error).message),
      );
    });
  });
});
