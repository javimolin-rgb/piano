/**
 * Transcripcion de audio a notas dentro del navegador.
 *
 * Es el mismo algoritmo del servicio de Python portado a TypeScript, y existe
 * porque en un iPad no hay ningun 127.0.0.1 al que llamar. Lo que se comprueba
 * aqui es que separa las notas de verdad: que no se come ninguna, que no
 * inventa ninguna, y que no confunde una nota con su vecina ni con su octava.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { analyseSalience, decodeNotes, resample, transcribeAudio } from "../dist/transcribe.js";
import { synthesizeMix, whiteNoise } from "../dist/synth.js";

const SR = 22050;

interface Evento {
  midi: number;
  atSec: number;
  durationSec: number;
  gain?: number;
}

async function transcribir(eventos: readonly Evento[], ruido = 0) {
  const dur = Math.max(...eventos.map((e) => e.atSec + e.durationSec)) + 0.6;
  const audio = synthesizeMix(eventos, dur, { sampleRate: SR });
  if (ruido > 0) {
    const n = whiteNoise(audio.length, ruido, 11);
    for (let i = 0; i < audio.length; i++) audio[i] = audio[i]! + n[i]!;
  }
  return transcribeAudio(audio, SR);
}

/** Empareja lo transcrito con lo tocado: devuelve perdidas y sobras. */
function comparar(
  eventos: readonly Evento[],
  notas: ReadonlyArray<{ midi: number; onsetSec: number }>,
  tolerancia = 0.12,
): { perdidas: Evento[]; sobras: string[] } {
  const pendientes = [...eventos];
  const sobras: string[] = [];
  for (const nota of notas) {
    const i = pendientes.findIndex(
      (e) => e.midi === nota.midi && Math.abs(e.atSec - nota.onsetSec) < tolerancia,
    );
    if (i >= 0) pendientes.splice(i, 1);
    else sobras.push(`${nota.midi}@${nota.onsetSec.toFixed(2)}`);
  }
  return { perdidas: pendientes, sobras };
}

async function exacto(nombre: string, eventos: readonly Evento[], ruido = 0): Promise<void> {
  const { notes } = await transcribir(eventos, ruido);
  const { perdidas, sobras } = comparar(eventos, notes);
  assert.deepEqual(
    { perdidas: perdidas.map((e) => `${e.midi}@${e.atSec}`), sobras },
    { perdidas: [], sobras: [] },
    nombre,
  );
}

describe("remuestreo", () => {
  test("deja la senal en la frecuencia de analisis", () => {
    const entrada = new Float32Array(44100);
    for (let i = 0; i < entrada.length; i++) entrada[i] = Math.sin((2 * Math.PI * 440 * i) / 44100);
    const salida = resample(entrada, 44100);
    assert.ok(Math.abs(salida.length - SR) <= 1, `${salida.length}`);
  });

  test("a su propia frecuencia no toca nada", () => {
    const entrada = Float64Array.from([1, -1, 0.5, -0.5]);
    assert.deepEqual([...resample(entrada, SR)], [1, -1, 0.5, -0.5]);
  });
});

describe("transcripcion", () => {
  test("una escala entera, nota por nota", async () => {
    await exacto(
      "escala",
      [60, 62, 64, 65, 67, 69, 71, 72].map((midi, i) => ({
        midi,
        atSec: 0.3 + i * 0.5,
        durationSec: 0.45,
      })),
    );
  });

  test("semitonos seguidos, sin confundir una nota con su vecina", async () => {
    await exacto(
      "semitonos",
      [64, 65, 66, 67].map((midi, i) => ({ midi, atSec: 0.3 + i * 0.5, durationSec: 0.45 })),
    );
  });

  test("un cluster cromatico de cuatro notas a la vez", async () => {
    await exacto(
      "cluster",
      [60, 61, 62, 63].map((midi) => ({ midi, atSec: 0.3, durationSec: 1.2 })),
    );
  });

  test("una cadencia de acordes, cada uno entero y en un solo ataque", async () => {
    // Aqui salia cada acorde **por duplicado**, 100 ms despues: el criterio de
    // tonalidad descartaba el transitorio del martillo, que es ruido de banda
    // ancha, y la curva de ataque salia partida en dos jorobas.
    await exacto(
      "cadencia",
      [
        [60, 64, 67],
        [65, 69, 72],
        [67, 71, 74],
        [60, 64, 67],
      ].flatMap((acorde, i) =>
        acorde.map((midi) => ({ midi, atSec: 0.3 + i * 0.8, durationSec: 0.7 })),
      ),
    );
  });

  test("octavas simultaneas, sin fantasmas por encima", async () => {
    // La octava es el caso dificil: el fundamental de la nota de arriba cae
    // exactamente donde esta el segundo parcial de la de abajo. Sin exigir que
    // en el ataque suba la energia **cruda** de la tecla, aparecian un Do6 y un
    // Do5 que nadie habia tocado.
    await exacto(
      "octavas",
      [
        [60, 72],
        [62, 74],
      ].flatMap((par, i) => par.map((midi) => ({ midi, atSec: 0.3 + i * 0.8, durationSec: 0.7 }))),
    );
  });

  test("una melodia sobre un acorde sostenido", async () => {
    await exacto("melodia+bajo", [
      ...[48, 53].map((midi, i) => ({ midi, atSec: 0.3 + i * 1.0, durationSec: 0.9 })),
      ...[72, 74, 76, 77].map((midi, i) => ({ midi, atSec: 0.3 + i * 0.5, durationSec: 0.45 })),
    ]);
  });

  test("un trino rapido sale nota a nota", async () => {
    await exacto(
      "trino",
      [72, 74, 72, 74, 72, 74].map((midi, i) => ({
        midi,
        atSec: 0.3 + i * 0.16,
        durationSec: 0.15,
      })),
    );
  });

  test("la misma tecla repetida cuenta como notas distintas", async () => {
    await exacto(
      "repetida",
      [67, 67, 67].map((midi, i) => ({ midi, atSec: 0.3 + i * 0.4, durationSec: 0.35 })),
    );
  });

  test("notas suaves, ocho veces mas flojas", async () => {
    await exacto(
      "suave",
      [60, 64, 67].map((midi, i) => ({
        midi,
        atSec: 0.3 + i * 0.5,
        durationSec: 0.45,
        gain: 0.12,
      })),
    );
  });

  test("con ruido de sala encima", async () => {
    await exacto(
      "con ruido",
      [60, 64, 67, 72].map((midi, i) => ({ midi, atSec: 0.3 + i * 0.5, durationSec: 0.45 })),
      0.004,
    );
  });

  test("el ruido blanco no produce ni una nota", async () => {
    const { notes } = await transcribeAudio(whiteNoise(2 * SR, 0.03, 5), SR);
    assert.equal(notes.length, 0, `invento ${notes.length} notas de puro ruido`);
  });

  test("el silencio no produce ni una nota", async () => {
    const { notes } = await transcribeAudio(new Float64Array(2 * SR), SR);
    assert.equal(notes.length, 0);
  });
});

describe("lo que acompana a las notas", () => {
  test("estima el tempo y la tonalidad de lo transcrito", async () => {
    const r = await transcribir(
      [60, 62, 64, 65, 67, 69, 71, 72].map((midi, i) => ({
        midi,
        atSec: 0.3 + i * 0.5,
        durationSec: 0.45,
      })),
    );
    // El barrido va de medio en medio bpm, y los ataques transcritos llevan el
    // error de fechado de la ventana, asi que se admite un paso.
    assert.ok(Math.abs(r.tempoBpm - 120) <= 0.5, `${r.tempoBpm} bpm`);
    assert.equal(r.keyRoot, 0, "una escala de Do mayor es Do mayor");
    assert.equal(r.keyIsMinor, false);
  });

  test("la velocidad distingue un golpe fuerte de uno flojo", async () => {
    const { notes } = await transcribir([
      { midi: 60, atSec: 0.3, durationSec: 0.5, gain: 1 },
      { midi: 67, atSec: 1.0, durationSec: 0.5, gain: 0.35 },
      { midi: 64, atSec: 1.7, durationSec: 0.5, gain: 1 },
    ]);
    const fuerte = notes.find((n) => n.midi === 60);
    const flojo = notes.find((n) => n.midi === 67);
    assert.ok(fuerte && flojo, `faltan notas: ${notes.map((n) => n.midi).join(",")}`);
    assert.ok(fuerte.velocity > flojo.velocity + 15, `${fuerte.velocity} vs ${flojo.velocity}`);
  });

  test("informa el avance de 0 a 1 sin saltarse el final", async () => {
    const vistos: number[] = [];
    const audio = synthesizeMix([{ midi: 60, atSec: 0.3, durationSec: 0.5 }], 1.5, {
      sampleRate: SR,
    });
    await transcribeAudio(audio, SR, { onProgress: (f) => void vistos.push(f) });
    assert.ok(vistos.length > 2, "no informo del avance");
    assert.equal(vistos[vistos.length - 1], 1);
    for (let i = 1; i < vistos.length; i++) {
      assert.ok(vistos[i]! >= vistos[i - 1]!, "el avance retrocedio");
    }
  });
});

describe("decodificacion", () => {
  test("una matriz vacia no da notas", () => {
    assert.deepEqual(decodeNotes([], 86), []);
  });

  test("la matriz de saliencia tiene una fila por fotograma", async () => {
    const audio = synthesizeMix([{ midi: 60, atSec: 0.2, durationSec: 0.5 }], 1.0, {
      sampleRate: SR,
    });
    const { salience, raw, frameRate } = await analyseSalience(audio, SR);
    assert.equal(salience.length, raw.length);
    assert.ok(Math.abs(frameRate - SR / 256) < 0.1);
    assert.ok(Math.abs(salience.length - audio.length / 256) <= 1);
  });
});
