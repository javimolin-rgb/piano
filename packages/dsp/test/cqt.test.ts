import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { ConstantQTransform } from "../dist/cqt.js";
import { CqtPitchAnalyser } from "../dist/cqt-detector.js";
import { MicrophoneNoteDetector } from "../dist/detector.js";
import { extractKeys, isTonal } from "../dist/key-salience.js";
import { synthesizeMix, whiteNoise } from "../dist/synth.js";

const SR = 22050;
const cqt = new ConstantQTransform({ sampleRate: SR });
const N = cqt.fftSize;
const FLOOR = cqt.floorKey;
const LOWEST = 21;

/** Energia por tecla de una mezcla, 150 ms despues del ataque. */
function perKey(
  events: ReadonlyArray<{ midi: number; gain?: number }>,
  noise = 0,
): Float64Array {
  const audio = synthesizeMix(
    events.map((e) => ({ midi: e.midi, atSec: 0, gain: e.gain })),
    2.0,
    { sampleRate: SR },
  );
  if (noise > 0) {
    const n = whiteNoise(audio.length, noise, 7);
    for (let i = 0; i < audio.length; i++) audio[i] = audio[i]! + n[i]!;
  }
  const off = Math.round(0.15 * SR);
  const frame = new Float64Array(N);
  for (let i = 0; i < N; i++) frame[i] = audio[off + i] ?? 0;
  return cqt.collapseToKeys(cqt.transformFrame(frame));
}

/** Nivel de referencia, el equivalente al percentil 99,9 de una grabacion. */
const REFERENCE = Math.max(...perKey([{ midi: 60 }]));

function detect(events: ReadonlyArray<{ midi: number; gain?: number }>, noise = 0): number[] {
  return extractKeys(perKey(events, noise), REFERENCE, { floorKey: FLOOR })
    .map((h) => h.key + LOWEST)
    .sort((a, b) => a - b);
}

describe("transformada de Q constante", () => {
  test("coincide con la del servicio de transcripcion", () => {
    // Mismo piso y mismo compromiso a proposito: es un algoritmo medido, no dos.
    assert.equal(cqt.fftSize, 1 << 14);
    assert.ok(Math.abs(cqt.q - 51.4) < 0.1, `Q = ${cqt.q}`);
    assert.ok(Math.abs(cqt.lowestResolvableHz - 69.2) < 0.5);
    assert.equal(FLOOR + LOWEST, 37, "la zona ciega llega hasta el MIDI 36");
  });

  test("el nucleo es disperso", () => {
    assert.ok(cqt.sparsity < 0.05, `dispersion ${cqt.sparsity}`);
  });

  test("la ventana se fija en tiempo, no en muestras", () => {
    // Un iPad a 48 kHz y un portatil a 44,1 tienen que oir lo mismo.
    const a = new CqtPitchAnalyser({ sampleRate: 44100 });
    const b = new CqtPitchAnalyser({ sampleRate: 48000 });
    assert.ok(Math.abs(a.windowSec - b.windowSec) < 0.2, `${a.windowSec} vs ${b.windowSec}`);
  });
});

describe("separacion de notas", () => {
  test("identifica exactamente cada tecla por encima del piso", () => {
    const wrong: string[] = [];
    for (let midi = FLOOR + LOWEST; midi <= 108; midi++) {
      const got = detect([{ midi }]);
      if (got.length !== 1 || got[0] !== midi) wrong.push(`${midi}->[${got}]`);
    }
    assert.equal(wrong.length, 0, `fallan ${wrong.length}: ${wrong.slice(0, 10).join(" ")}`);
  });

  test("separa cada par de semitonos contiguos por encima del piso", () => {
    // Es la prueba central de todo esto. Con la saliencia sobre FFT de ventana
    // fija que habia antes, solo 19 de 87 pares salian bien, porque el lobulo
    // de la ventana es mas ancho que el semitono que separa las dos notas.
    const wrong: string[] = [];
    for (let midi = FLOOR + LOWEST; midi <= 107; midi++) {
      const got = detect([{ midi }, { midi: midi + 1 }]);
      if (got.length !== 2 || got[0] !== midi || got[1] !== midi + 1) {
        wrong.push(`${midi}+${midi + 1}->[${got}]`);
      }
    }
    assert.equal(wrong.length, 0, `fallan ${wrong.length}: ${wrong.slice(0, 10).join(" ")}`);
  });

  test("un semitono ocho veces mas flojo que su vecino sigue contando", () => {
    // El umbral de faldon heredado del modelo sobre FFT era 0,9 y se cargaba
    // pares reales: dos notas que difieren un 14 %, cosa corriente, no pasaban.
    assert.deepEqual(detect([{ midi: 64 }, { midi: 65, gain: 0.125 }]), [64, 65]);
  });

  test("un racimo cromatico de cuatro notas sale entero", () => {
    assert.deepEqual(detect([{ midi: 60 }, { midi: 61 }, { midi: 62 }, { midi: 63 }]), [
      60, 61, 62, 63,
    ]);
  });

  test("acordes corrientes", () => {
    assert.deepEqual(detect([{ midi: 60 }, { midi: 64 }, { midi: 67 }]), [60, 64, 67]);
    assert.deepEqual(detect([{ midi: 55 }, { midi: 59 }, { midi: 62 }, { midi: 65 }]), [
      55, 59, 62, 65,
    ]);
    assert.deepEqual(detect([{ midi: 60 }, { midi: 72 }]), [60, 72], "octava simultanea");
  });
});

describe("ruido", () => {
  test("el ruido blanco no produce ninguna nota", () => {
    const audio = whiteNoise(2 * SR, 0.02, 3);
    const off = Math.round(0.15 * SR);
    const frame = new Float64Array(N);
    for (let i = 0; i < N; i++) frame[i] = audio[off + i] ?? 0;
    const hits = extractKeys(cqt.collapseToKeys(cqt.transformFrame(frame)), REFERENCE, {
      floorKey: FLOOR,
    });
    assert.equal(hits.length, 0, `invento ${hits.length} notas de puro ruido`);
  });

  test("la concentracion separa musica de ruido", () => {
    // Medido: ruido blanco 4-7, nota con ruido 112, acorde 167, nota sola 796.
    assert.ok(!isTonal(perKeyNoise(), 20), "el ruido no debe pasar por tonal");
    assert.ok(isTonal(perKey([{ midi: 60 }]), 20), "una nota si");
  });

  test("una nota con ruido de sala encima se sigue oyendo", () => {
    assert.deepEqual(detect([{ midi: 69 }], 0.012), [69]);
    assert.deepEqual(detect([{ midi: 60 }, { midi: 64 }, { midi: 67 }], 0.004), [60, 64, 67]);
  });
});

function perKeyNoise(): Float64Array {
  const audio = whiteNoise(2 * SR, 0.02, 3);
  const off = Math.round(0.15 * SR);
  const frame = new Float64Array(N);
  for (let i = 0; i < N; i++) frame[i] = audio[off + i] ?? 0;
  return cqt.collapseToKeys(cqt.transformFrame(frame));
}

describe("una nota nueva sobre otra que ya suena", () => {
  const LIVE_SR = 44100;

  function overlay(first: number, second: number): number[] {
    const an = new CqtPitchAnalyser({ sampleRate: LIVE_SR });
    const audio = synthesizeMix(
      [
        { midi: first, atSec: 0 },
        { midi: second, atSec: 0.8 },
      ],
      3.0,
      { sampleRate: LIVE_SR },
    );
    const at = (t: number) => Math.round(t * LIVE_SR);
    an.push(audio.subarray(0, at(0.78)));
    const before = an.snapshot();
    an.push(audio.subarray(at(0.78), at(0.95)));
    return an
      .analyse(0.95, before)
      .hits.map((h) => h.key + LOWEST)
      .sort((a, b) => a - b);
  }

  test("se oye la nota nueva, y solo ella", () => {
    // Analizar el **incremento** es lo que resuelve la octava, que en un
    // fotograma estatico es ambigua: el 2o parcial del Do4 cae exactamente
    // donde esta el fundamental del Do5.
    assert.deepEqual(overlay(60, 72), [72], "Do5 sobre Do4");
    assert.deepEqual(overlay(72, 60), [60], "Do4 bajo Do5");
    assert.deepEqual(overlay(64, 65), [65], "semitono encima");
    assert.deepEqual(overlay(60, 67), [67], "quinta encima");
  });
});

describe("detector de punta a punta", () => {
  const LIVE_SR = 44100;

  function run(
    events: ReadonlyArray<{ midi: number; atSec: number; durationSec?: number }>,
    totalSec: number,
    options = {},
  ): Map<string, number[]> {
    const det = new MicrophoneNoteDetector({ sampleRate: LIVE_SR, ...options });
    const audio = synthesizeMix(events, totalSec, { sampleRate: LIVE_SR });
    const notes = [];
    for (let i = 0; i < audio.length; i += 512) {
      notes.push(...det.process(audio.subarray(i, i + 512)));
    }
    const byTime = new Map<string, number[]>();
    for (const n of notes) {
      const t = n.timeSec.toFixed(2);
      if (!byTime.has(t)) byTime.set(t, []);
      byTime.get(t)!.push(n.midi);
    }
    for (const v of byTime.values()) v.sort((a, b) => a - b);
    return byTime;
  }

  test("una nota: un ataque, una altura, en su momento", () => {
    const got = run([{ midi: 60, atSec: 0.3 }], 2.0);
    assert.deepEqual([...got.entries()], [["0.30", [60]]]);
  });

  test("una escala, nota a nota", () => {
    const seq = [60, 62, 64, 65, 67];
    const got = run(
      seq.map((midi, i) => ({ midi, atSec: 0.3 + i * 0.45, durationSec: 0.4 })),
      3.5,
    );
    assert.deepEqual([...got.values()], seq.map((m) => [m]));
  });

  test("semitonos consecutivos, sin confundirse con el vecino", () => {
    const seq = [64, 65, 66];
    const got = run(
      seq.map((midi, i) => ({ midi, atSec: 0.3 + i * 0.5, durationSec: 0.45 })),
      2.5,
    );
    assert.deepEqual([...got.values()], seq.map((m) => [m]));
  });

  test("un acorde sale entero y en un solo ataque", () => {
    const got = run([60, 64, 67].map((midi) => ({ midi, atSec: 0.3 })), 2.5);
    assert.deepEqual([...got.entries()], [["0.30", [60, 64, 67]]]);
  });

  test("una nota grave, que necesita la segunda pasada", () => {
    // El atomo de un La2 (110 Hz) dura 467 ms. Analizada a los 160 ms salia
    // como [45, 57, 64, 73]: la nota y tres armonicos suyos ascendidos a notas.
    const got = run([{ midi: 45, atSec: 0.3 }], 2.0);
    assert.deepEqual([...got.values()], [[45]]);
  });

  test("un trino rapido no se emborrona", () => {
    // A 0,14 s por nota, la siguiente entra en la ventana antes de que a la
    // anterior le toque analizarse. Se resuelve mirando la ventana que termina
    // justo antes del ataque nuevo.
    const seq = [72, 74, 72, 74];
    const got = run(
      seq.map((midi, i) => ({ midi, atSec: 0.3 + i * 0.14, durationSec: 0.13 })),
      1.5,
    );
    assert.deepEqual([...got.values()], seq.map((m) => [m]));
  });

  test("funciona a cualquier tamano de FFT", () => {
    // La ventana de la mediana del detector de ataques se deriva del tamano de
    // la FFT. Con la semiventana fija que habia antes, con fftSize 8192 no se
    // detectaba **ningun** ataque: la mediana subia junto con el ataque.
    for (const fftSize of [2048, 4096, 8192]) {
      const got = run([{ midi: 60, atSec: 0.3 }], 2.0, { fftSize });
      assert.deepEqual([...got.values()], [[60]], `con fftSize ${fftSize}`);
    }
  });

  test("la latencia de fechado y la de identificacion son distintas", () => {
    // Confundirlas adelantaria todas las notas 160 ms.
    const det = new MicrophoneNoteDetector({ sampleRate: LIVE_SR });
    assert.ok(det.identificationDelayMs > det.intrinsicLatencyMs);
  });
});

describe("cuanto dura la evidencia de cada nota", () => {
  test("la ventana de una nota es el atomo de la CQT en su zona", () => {
    const d = new MicrophoneNoteDetector({ sampleRate: 44100 });
    // Q periodos del fundamental: casi cinco veces mas largo en La2 que en Do5,
    // que es justo lo que obliga a identificar en dos pasadas.
    assert.ok(Math.abs(d.windowSecFor(72) - 0.098) < 0.005, `${d.windowSecFor(72)}`);
    assert.ok(Math.abs(d.windowSecFor(45) - 0.468) < 0.01, `${d.windowSecFor(45)}`);
    // Monotona y decreciente: cuanto mas aguda, antes se sabe.
    for (let m = 22; m <= 108; m++) {
      assert.ok(d.windowSecFor(m) < d.windowSecFor(m - 1), `MIDI ${m}`);
    }
  });

  test("no depende de la frecuencia de muestreo", () => {
    const a = new MicrophoneNoteDetector({ sampleRate: 44100 });
    const b = new MicrophoneNoteDetector({ sampleRate: 48000 });
    assert.ok(Math.abs(a.windowSecFor(60) - b.windowSecFor(60)) < 1e-9);
  });
});
