/**
 * De audio a cancion tocable, de punta a punta.
 *
 * Las pruebas de cada pieza por separado -- CQT, extraccion, transcripcion,
 * manos, digitacion -- pueden pasar todas y la cadena entera seguir dando algo
 * inservible: un tempo al doble convierte las negras en blancas, y un reparto
 * de manos equivocado le pide al alumno que toque la melodia con la izquierda.
 * Esto sintetiza piezas de mano conocida y comprueba lo que de verdad importa:
 * que las notas esten, que esten donde deben, y que cada una vaya a su mano.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { buildSong, Hand, SourceKind } from "@anything-piano/core";

import { synthesizeMix } from "../dist/synth.js";
import { transcribeAudio } from "../dist/transcribe.js";

const SR = 22050;
const BPM = 100;
const SPB = 60 / BPM;
const START = 0.3;

/** Una nota de la pieza: altura, tiempo en pulsos, duracion y mano. */
type Nota = [midi: number, beat: number, durBeats: number, mano: Hand];

async function tocar(notas: readonly Nota[]) {
  const eventos = notas.map(([midi, beat, dur]) => ({
    midi,
    atSec: START + beat * SPB,
    durationSec: dur * SPB * 0.9,
  }));
  const total = Math.max(...eventos.map((e) => e.atSec + e.durationSec)) + 0.6;
  const transcription = await transcribeAudio(synthesizeMix(eventos, total, { sampleRate: SR }), SR);
  return buildSong(transcription, {
    id: "prueba",
    title: "prueba",
    source: { kind: SourceKind.AudioUpload, reference: "prueba.wav" },
    createdAt: new Date(0).toISOString(),
  });
}

/** Comprueba que estan todas, cada una en su sitio y en su mano. */
async function comprobar(notas: readonly Nota[], tolerancia = 0.3): Promise<void> {
  const song = await tocar(notas);
  const fallos: string[] = [];

  for (const [midi, beat, , mano] of notas) {
    const esperadoSec = START + beat * SPB;
    const hallada = song.notes.find(
      (n) => n.midi === midi && Math.abs(n.startSec - esperadoSec) < SPB * tolerancia,
    );
    if (!hallada) {
      fallos.push(`falta ${midi} en el pulso ${beat}`);
    } else if (hallada.hand !== mano) {
      fallos.push(`${midi} en el pulso ${beat} fue a la ${hallada.hand}`);
    }
  }

  const sobras = song.notes.filter(
    (n) =>
      !notas.some(
        ([midi, beat]) =>
          midi === n.midi && Math.abs(n.startSec - (START + beat * SPB)) < SPB * tolerancia,
      ),
  );
  for (const s of sobras) fallos.push(`sobra ${s.midi} en ${s.startSec.toFixed(2)} s`);

  assert.deepEqual(fallos, []);
  assert.ok(Math.abs(song.tempoBpm - BPM) <= 1, `tempo ${song.tempoBpm}, se esperaba ${BPM}`);
}

describe("de audio a cancion", () => {
  test("un bajo de alberti: corcheas a la izquierda, melodia a la derecha", async () => {
    await comprobar([
      [72, 0, 1, Hand.Right],
      [74, 1, 1, Hand.Right],
      [76, 2, 1, Hand.Right],
      [77, 3, 1, Hand.Right],
      ...([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((b, i) => [
        [48, 55, 52, 55][i % 4]!,
        b,
        0.5,
        Hand.Left,
      ]) as Nota[]),
    ]);
  });

  test("octavas paralelas: una linea por mano", async () => {
    await comprobar(
      [60, 62, 64, 65].flatMap((m, i): Nota[] => [
        [m + 12, i, 1, Hand.Right],
        [m, i, 1, Hand.Left],
      ]),
    );
  });

  test("una melodia sola no se reparte entre las dos manos", async () => {
    await comprobar(
      [67, 69, 71, 72, 74, 72, 71, 69].map((m, i): Nota => [m, i * 0.5, 0.5, Hand.Right]),
    );
  });

  test("el tempo de una corriente de corcheas no sale al doble", async () => {
    // Todos los ataques caen en el pulso tanto a 100 como a 200, asi que la
    // alineacion no distingue: lo hace la ventana de preferencia perceptiva.
    const song = await tocar(
      [67, 69, 71, 72, 74, 72, 71, 69].map((m, i): Nota => [m, i * 0.5, 0.5, Hand.Right]),
    );
    assert.ok(Math.abs(song.tempoBpm - BPM) <= 1, `${song.tempoBpm} bpm`);
  });

  test("la cancion sale con su rejilla, sus compases y su tonalidad", async () => {
    const song = await tocar([
      [60, 0, 1, Hand.Right],
      [64, 1, 1, Hand.Right],
      [67, 2, 1, Hand.Right],
      [72, 3, 1, Hand.Right],
    ]);
    assert.equal(song.keyRoot, 0, "Do mayor");
    assert.equal(song.keyIsMinor, false);
    assert.ok(song.sections.length >= 1);
    assert.ok(song.events.length >= 4, "cada nota es un evento propio");
    assert.equal(song.lowestMidi, 60);
    assert.equal(song.highestMidi, 72);
    // Cada nota tiene un dedo asignado, que es lo que el teclado pinta.
    for (const n of song.notes) assert.ok(n.finger >= 1 && n.finger <= 5, `dedo ${n.finger}`);
  });
});
