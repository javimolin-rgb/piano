import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { midiToFreq, InputSource } from "@anything-piano/core";

import { FFT, hannWindow, parabolicOffset } from "../dist/fft.js";
import { extractPitches, computeSalience, partialFrequency } from "../dist/polyphonic.js";
import { pickOnsets, spectralFlux, StreamingOnsetDetector } from "../dist/onset.js";
import {
  MicrophoneNoteDetector,
  rmsToVelocity,
  DEFAULT_DETECTOR_OPTIONS,
} from "../dist/detector.js";
import { parseMidiMessage, MidiKeyboardBridge } from "../dist/midi.js";
import { estimateLatency, estimateTuning } from "../dist/calibration.js";
import { synthesizeNote, synthesizeMix, whiteNoise } from "../dist/synth.js";

const SR = 44100;
const FFT_SIZE = 8192;

/** Espectro de magnitud de un fragmento, con ventana de Hann. */
function spectrumOf(signal: Float32Array, size = FFT_SIZE, offset = 0): Float64Array {
  const fft = new FFT(size);
  const win = hannWindow(size);
  const frame = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    frame[i] = (signal[offset + i] ?? 0) * win[i]!;
  }
  return fft.magnitudeSpectrum(frame);
}

describe("FFT", () => {
  test("una sinusoide aparece en su bin", () => {
    const size = 1024;
    const fft = new FFT(size);
    const binIndex = 64;
    const signal = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      signal[i] = Math.sin((2 * Math.PI * binIndex * i) / size);
    }
    const mag = fft.magnitudeSpectrum(signal);
    let peak = 0;
    for (let i = 1; i < mag.length; i++) if (mag[i]! > mag[peak]!) peak = i;
    assert.equal(peak, binIndex);
  });

  test("la componente continua va al bin 0", () => {
    const fft = new FFT(256);
    const signal = new Float64Array(256).fill(1);
    const mag = fft.magnitudeSpectrum(signal);
    assert.ok(Math.abs(mag[0]! - 256) < 1e-6);
    for (let i = 1; i < mag.length; i++) assert.ok(mag[i]! < 1e-6, `bin ${i}`);
  });

  test("conserva la energia (Parseval)", () => {
    const size = 512;
    const fft = new FFT(size);
    const signal = new Float64Array(size);
    for (let i = 0; i < size; i++) signal[i] = Math.sin(i * 0.1) + 0.5 * Math.cos(i * 0.37);

    const timeEnergy = signal.reduce((s, x) => s + x * x, 0);
    const real = Float64Array.from(signal);
    const imag = new Float64Array(size);
    fft.transform(real, imag);
    let freqEnergy = 0;
    for (let i = 0; i < size; i++) freqEnergy += real[i]! ** 2 + imag[i]! ** 2;
    assert.ok(
      Math.abs(freqEnergy / size - timeEnergy) / timeEnergy < 1e-10,
      `tiempo ${timeEnergy} vs frecuencia ${freqEnergy / size}`,
    );
  });

  test("rechaza tamanos que no son potencia de dos", () => {
    assert.throws(() => new FFT(1000));
    assert.throws(() => new FFT(0));
  });

  test("la ventana de Hann empieza y acaba en cero", () => {
    const w = hannWindow(64);
    assert.ok(Math.abs(w[0]!) < 1e-12);
    assert.ok(Math.abs(w[63]!) < 1e-12);
    assert.ok(Math.abs(w[32]! - 1) < 0.01, "el centro vale aproximadamente 1");
  });

  test("la interpolacion parabolica situa el vertice", () => {
    // El desplazamiento se cuenta en bins respecto al maximo: negativo es hacia
    // el bin anterior (frecuencia menor), positivo hacia el siguiente.
    assert.ok(Math.abs(parabolicOffset(1, 2, 1)) < 1e-12, "pico simetrico -> sin desplazamiento");
    assert.ok(parabolicOffset(1.5, 2, 1) < 0, "mas energia a la izquierda -> el pico real cae a la izquierda");
    assert.ok(parabolicOffset(1, 2, 1.5) > 0, "mas energia a la derecha -> el pico real cae a la derecha");
    assert.ok(Math.abs(parabolicOffset(0, 0, 0)) < 1e-9, "plano -> sin desplazamiento");
    // Y nunca se sale del bin: un desplazamiento mayor que medio bin
    // significaria que el maximo no era este bin.
    for (const [a, b, c] of [[10, 11, 0], [0, 11, 10], [1, 1.0001, 1]] as const) {
      assert.ok(Math.abs(parabolicOffset(a, b, c)) <= 0.5);
    }
  });
});

describe("modelo de parciales", () => {
  test("sin inarmonicidad los parciales son multiplos exactos", () => {
    for (let k = 1; k <= 8; k++) {
      assert.ok(Math.abs(partialFrequency(100, k, 0) - 100 * k) < 1e-9);
    }
  });

  test("la inarmonicidad sube los parciales altos, como predice la formula", () => {
    // Con B = 1e-4, el 8o parcial queda 1200*log2(sqrt(1+64e-4)) = 5.5 cents alto.
    const exact = 8 * 100;
    const real = partialFrequency(100, 8, 1e-4);
    const cents = 1200 * Math.log2(real / exact);
    assert.ok(Math.abs(cents - 5.53) < 0.05, `${cents} cents`);
    // Y el fundamental no se mueve apreciablemente.
    const c1 = 1200 * Math.log2(partialFrequency(100, 1, 1e-4) / 100);
    assert.ok(Math.abs(c1) < 0.1);
  });

  test("en el bajo la desviacion es mucho mayor", () => {
    const cents = 1200 * Math.log2(partialFrequency(100, 8, 5e-4) / 800);
    assert.ok(cents > 20, `con B=5e-4 el 8o parcial deberia pasar de 20 cents, da ${cents}`);
  });
});

describe("saliencia armonica", () => {
  test("una nota de piano puntua mas alto en su propia altura", () => {
    const note = synthesizeNote(60, 1.0, { sampleRate: SR });
    const spec = spectrumOf(note, FFT_SIZE, 2000);
    const sal = computeSalience(spec, SR, FFT_SIZE);

    let best = 0;
    for (let i = 1; i < sal.length; i++) if (sal[i]! > sal[best]!) best = i;
    assert.equal(21 + best, 60, `la saliencia maxima cae en MIDI ${21 + best}`);
  });

  test("la octava superior tambien puntua, por eso hace falta restar", () => {
    // Este test documenta el problema que resuelve la extraccion iterativa.
    const note = synthesizeNote(60, 1.0, { sampleRate: SR });
    const spec = spectrumOf(note, FFT_SIZE, 2000);
    const sal = computeSalience(spec, SR, FFT_SIZE);
    const atC4 = sal[60 - 21]!;
    const atC5 = sal[72 - 21]!;
    assert.ok(atC5 > 0.3 * atC4, "la octava recibe evidencia aparente del 2o parcial");
    assert.ok(atC4 > atC5, "pero menos que la nota real");
  });
});

describe("extraccion polifonica", () => {
  /** Detecta las alturas de una mezcla, tomando la ventana tras el ataque. */
  function detect(midis: number[], options = {}) {
    const mix = synthesizeMix(
      midis.map((midi) => ({ midi, atSec: 0 })),
      1.2,
      { sampleRate: SR },
    );
    const spec = spectrumOf(mix, FFT_SIZE, 2000);
    return extractPitches(spec, SR, FFT_SIZE, options).map((p) => p.midi).sort((a, b) => a - b);
  }

  test("una sola nota, en todo el teclado util", () => {
    for (const midi of [36, 48, 55, 60, 67, 72, 79, 84, 91]) {
      const found = detect([midi]);
      assert.ok(found.includes(midi), `MIDI ${midi}: detectado ${found.join(",")}`);
    }
  });

  test("no inventa la octava de arriba sobre una nota sola", () => {
    for (const midi of [48, 60, 72]) {
      const found = detect([midi]);
      assert.ok(
        !found.includes(midi + 12),
        `MIDI ${midi}: aparecio la octava fantasma, detectado ${found.join(",")}`,
      );
    }
  });

  test("no inventa la quinta a partir del tercer parcial", () => {
    // El 3er parcial de Do4 cae casi exactamente en Sol5. Un detector ingenuo
    // reportaria un Sol que nadie ha tocado.
    const found = detect([60]);
    assert.ok(!found.includes(79), `apareció Sol5 fantasma: ${found.join(",")}`);
  });

  test("una triada mayor", () => {
    const found = detect([60, 64, 67]);
    for (const expected of [60, 64, 67]) {
      assert.ok(found.includes(expected), `falta ${expected} en ${found.join(",")}`);
    }
  });

  test("una octava tocada de verdad si se detecta como dos notas", () => {
    // Es el caso dificil: Do4 + Do5 tiene que distinguirse de Do4 solo. Lo que
    // los separa es la energia extra en los parciales pares.
    const found = detect([60, 72]);
    assert.ok(found.includes(60), `falta Do4 en ${found.join(",")}`);
    assert.ok(found.includes(72), `falta Do5 en ${found.join(",")}`);
  });

  test("un intervalo de quinta", () => {
    const found = detect([60, 67]);
    assert.ok(found.includes(60) && found.includes(67), `detectado ${found.join(",")}`);
  });

  test("respeta el maximo de polifonia", () => {
    const mix = synthesizeMix(
      [60, 62, 64, 65, 67, 69, 71].map((midi) => ({ midi, atSec: 0 })),
      1.2,
      { sampleRate: SR },
    );
    const spec = spectrumOf(mix, FFT_SIZE, 2000);
    const found = extractPitches(spec, SR, FFT_SIZE, { maxPolyphony: 3 });
    assert.ok(found.length <= 3);
  });

  test("el silencio no produce notas", () => {
    const silence = new Float32Array(FFT_SIZE * 2);
    const spec = spectrumOf(silence);
    assert.equal(extractPitches(spec, SR, FFT_SIZE).length, 0);
  });

  test("la nota mas floja de un acorde real supera el filtro del emparejador", () => {
    // `strength` y `confidence` responden preguntas distintas: la nota mas floja
    // de un acorde pesa poco en la mezcla pero es igual de cierta. Si el
    // detector reportara la primera como confianza, el emparejador la tiraria
    // por debajo de su minConfidence de 0.5.
    const mix = synthesizeMix(
      [60, 72].map((midi) => ({ midi, atSec: 0 })),
      1.2,
      { sampleRate: SR },
    );
    const spec = spectrumOf(mix, FFT_SIZE, 2000);
    const found = extractPitches(spec, SR, FFT_SIZE);
    const weakest = found[found.length - 1]!;
    assert.ok(weakest.strength < 0.5, `strength ${weakest.strength} deberia ser baja`);
    assert.ok(weakest.confidence >= 0.5, `confidence ${weakest.confidence} deberia pasar el filtro`);
  });

  test("la primera nota devuelta es la de mayor fuerza", () => {
    const mix = synthesizeMix(
      [
        { midi: 60, atSec: 0, gain: 1.0 },
        { midi: 67, atSec: 0, gain: 0.35 },
      ],
      1.2,
      { sampleRate: SR },
    );
    const spec = spectrumOf(mix, FFT_SIZE, 2000);
    const found = extractPitches(spec, SR, FFT_SIZE);
    assert.equal(found[0]!.midi, 60);
    assert.ok(found[0]!.strength >= (found[1]?.strength ?? 0));
  });
});

describe("precision de afinacion", () => {
  test("mide la desviacion en cents de un piano desafinado", () => {
    // Un piano 30 cents bajo: se sintetiza con A4 = 440*2^(-30/1200).
    const flatA4 = 440 * Math.pow(2, -30 / 1200);
    const note = synthesizeNote(60, 1.0, { sampleRate: SR }, flatA4);
    const spec = spectrumOf(note, FFT_SIZE, 2000);
    const found = extractPitches(spec, SR, FFT_SIZE, {}, 440);

    assert.equal(found[0]!.midi, 60, "la nota sigue identificandose como Do4");
    assert.ok(
      Math.abs(found[0]!.centsOffset - -30) < 8,
      `desviacion medida ${found[0]!.centsOffset} cents, esperada -30`,
    );
  });

  test("con la referencia correcta, la desviacion es casi cero", () => {
    const note = synthesizeNote(69, 1.0, { sampleRate: SR });
    const spec = spectrumOf(note, FFT_SIZE, 2000);
    const found = extractPitches(spec, SR, FFT_SIZE, {}, 440);
    assert.ok(Math.abs(found[0]!.centsOffset) < 6, `${found[0]!.centsOffset} cents`);
  });

  test("una nota a medio semitono se resuelve al vecino, no a la original", () => {
    // Frontera de decision: +60 cents sobre Do4 ya es mas cerca de Do#4.
    const sharpA4 = 440 * Math.pow(2, 60 / 1200);
    const note = synthesizeNote(60, 1.0, { sampleRate: SR }, sharpA4);
    const spec = spectrumOf(note, FFT_SIZE, 2000);
    const found = extractPitches(spec, SR, FFT_SIZE, {}, 440);
    assert.equal(found[0]!.midi, 61, `obtenido ${found[0]!.midi}`);
  });
});

describe("deteccion de ataques", () => {
  test("el flujo espectral solo cuenta los aumentos", () => {
    const rising = Float64Array.from([0, 1, 2, 3]);
    const falling = Float64Array.from([0, 3, 2, 1]);
    assert.ok(spectralFlux(rising, falling) > 0, "subir produce flujo");
    assert.equal(spectralFlux(falling, falling), 0, "no cambiar no produce flujo");
    // Bajar en todos los bins no produce flujo: soltar la tecla no es un ataque.
    const quiet = Float64Array.from([0, 0.5, 0.5, 0.5]);
    assert.equal(spectralFlux(quiet, rising), 0);
  });

  test("encuentra los ataques de una secuencia de notas", () => {
    const times = [0.2, 0.6, 1.0, 1.4];
    const mix = synthesizeMix(
      times.map((atSec) => ({ midi: 60, atSec, durationSec: 0.35 })),
      1.8,
      { sampleRate: SR },
    );

    const hop = 512;
    const size = 2048;
    const fft = new FFT(size);
    const win = hannWindow(size);
    const flux: number[] = [];
    let prev = new Float64Array((size >> 1) + 1);

    for (let start = 0; start + size < mix.length; start += hop) {
      const frame = new Float64Array(size);
      for (let i = 0; i < size; i++) frame[i] = mix[start + i]! * win[i]!;
      const mag = fft.magnitudeSpectrum(frame);
      flux.push(spectralFlux(mag, prev));
      prev = Float64Array.from(mag);
    }

    const onsets = pickOnsets(flux, hop / SR);

    // Cada ataque real tiene **una** deteccion cerca, y solo una.
    //
    // El instante que devuelve `pickOnsets` es el comienzo de la ventana que
    // contenia el ataque, no su centro, asi que va sistematicamente adelantado
    // en algo menos de una ventana (2048 muestras son 46 ms) mas lo que tarde
    // en subir el flujo. Por eso la tolerancia es de 0,12 s.
    //
    // Lo que de verdad comprueba esta prueba es que no haya dobles. Antes del
    // criterio de pico, cada nota producia **dos** detecciones -- 0,174 y
    // 0,302 para la nota de 0,2 -- y la nota se reportaba dos veces.
    for (const t of times) {
      const near = onsets.filter((o) => Math.abs(o.timeSec - t) < 0.12);
      assert.equal(
        near.length,
        1,
        `${near.length} detecciones cerca de ${t}s: ${onsets.map((o) => o.timeSec.toFixed(3))}`,
      );
    }
  });

  test("el tiempo muerto evita dobles disparos sobre un mismo golpe", () => {
    const flux = [0, 10, 9, 8, 7, 10, 2, 1, 0.5, 0.2];
    const hop = 0.01; // 10 ms
    const onsets = pickOnsets(flux, hop, { refractorySec: 0.05, lambda: 1.2 });
    for (let i = 0; i + 1 < onsets.length; i++) {
      assert.ok(onsets[i + 1]!.timeSec - onsets[i]!.timeSec >= 0.05);
    }
  });

  test("el detector en vivo es causal y confirma el pico un fotograma despues", () => {
    const det = new StreamingOnsetDetector(0.0116, { medianHalfWindow: 3, lambda: 1.2 });
    const results: Array<number | null> = [];
    for (const f of [0.01, 0.01, 0.01, 0.01, 5.0, 2.0, 0.01, 0.01]) {
      const r = det.push(f);
      results.push(r ? r.frameIndex : null);
    }
    const detectedAt = results.findIndex((r) => r !== null);
    assert.ok(detectedAt > 0, "deberia detectar el pico");
    assert.equal(results[detectedAt], 4, "el pico estaba en el fotograma 4");
    assert.ok(detectedAt > 4, "y se confirma despues, no en el mismo fotograma");
  });

  test("reiniciar lo deja limpio", () => {
    const det = new StreamingOnsetDetector(0.01);
    for (const f of [0.1, 5, 2]) det.push(f);
    det.reset();
    assert.equal(det.push(0.1), null);
  });
});

describe("detector por microfono de punta a punta", () => {
  test("detecta una nota tocada en un flujo de audio", () => {
    const audio = synthesizeMix([{ midi: 60, atSec: 0.3 }], 1.2, { sampleRate: SR });
    const det = new MicrophoneNoteDetector({ sampleRate: SR, fftSize: FFT_SIZE });

    const notes = [];
    const blockSize = 128;
    for (let i = 0; i < audio.length; i += blockSize) {
      notes.push(...det.process(audio.subarray(i, i + blockSize)));
    }

    assert.ok(notes.length > 0, "no detecto nada");
    assert.ok(notes.some((n) => n.midi === 60), `detectado ${notes.map((n) => n.midi).join(",")}`);
    assert.equal(notes[0]!.source, InputSource.Microphone);
    assert.ok(notes[0]!.confidence > 0 && notes[0]!.confidence <= 1);
  });

  test("detecta una secuencia de notas distintas en el orden correcto", () => {
    const seq = [60, 64, 67, 72];
    const audio = synthesizeMix(
      seq.map((midi, i) => ({ midi, atSec: 0.3 + i * 0.5, durationSec: 0.45 })),
      0.3 + seq.length * 0.5 + 0.3,
      { sampleRate: SR },
    );
    const det = new MicrophoneNoteDetector({ sampleRate: SR, fftSize: FFT_SIZE });

    const notes = [];
    for (let i = 0; i < audio.length; i += 128) {
      notes.push(...det.process(audio.subarray(i, i + 128)));
    }

    // La primera deteccion de cada altura esperada, en orden.
    const firstSeen: number[] = [];
    for (const n of notes) {
      if (seq.includes(n.midi) && !firstSeen.includes(n.midi)) firstSeen.push(n.midi);
    }
    assert.deepEqual(firstSeen, seq, `obtenido ${firstSeen.join(",")}`);
  });

  test("el ruido de fondo por debajo del suelo no genera notas", () => {
    const noise = whiteNoise(SR, 0.0005);
    const det = new MicrophoneNoteDetector({ sampleRate: SR, fftSize: FFT_SIZE, noiseFloorRms: 0.002 });
    const notes = [];
    for (let i = 0; i < noise.length; i += 128) {
      notes.push(...det.process(noise.subarray(i, i + 128)));
    }
    assert.equal(notes.length, 0, `el ruido produjo ${notes.length} notas`);
  });

  test("la latencia intrinseca es coherente con los parametros", () => {
    const det = new MicrophoneNoteDetector({ sampleRate: SR, fftSize: 4096, hopSize: 512 });
    // Media ventana (46.4 ms) + un fotograma (11.6 ms). No incluye el retardo
    // de identificacion: la marca de tiempo ya se corrige al detectar el
    // ataque, asi que sumarlo adelantaria todas las notas.
    assert.ok(Math.abs(det.intrinsicLatencyMs - 58) < 2, `${det.intrinsicLatencyMs} ms`);
    // Y el retardo de identificacion se informa aparte.
    assert.ok(det.identificationDelayMs > det.intrinsicLatencyMs);
    // Una ventana mas corta reduce la latencia.
    const fast = new MicrophoneNoteDetector({ sampleRate: SR, fftSize: 2048, hopSize: 256 });
    assert.ok(fast.intrinsicLatencyMs < det.intrinsicLatencyMs);
  });

  test("reiniciar lo deja listo para otra sesion", () => {
    const audio = synthesizeMix([{ midi: 60, atSec: 0.3 }], 1.0, { sampleRate: SR });
    const det = new MicrophoneNoteDetector({ sampleRate: SR, fftSize: FFT_SIZE });
    for (let i = 0; i < audio.length; i += 128) det.process(audio.subarray(i, i + 128));
    det.reset();
    assert.equal(det.currentTimeSec, 0);
  });

  test("la velocity crece con la energia", () => {
    assert.ok(rmsToVelocity(0.3) > rmsToVelocity(0.03));
    assert.ok(rmsToVelocity(0.03) > rmsToVelocity(0.003));
    assert.equal(rmsToVelocity(0), 1);
    assert.ok(rmsToVelocity(1) <= 127);
  });
});

describe("entrada MIDI", () => {
  test("traduce Note On y Note Off", () => {
    const on = parseMidiMessage([0x90, 60, 100], 1.5);
    assert.equal(on?.type, "noteOn");
    assert.equal(on!.type === "noteOn" ? on.note.midi : 0, 60);
    assert.equal(on!.type === "noteOn" ? on.note.velocity : 0, 100);
    assert.equal(on!.type === "noteOn" ? on.note.confidence : 0, 1);

    const off = parseMidiMessage([0x80, 60, 0], 2.0);
    assert.equal(off?.type, "noteOff");
  });

  test("Note On con velocity cero es un Note Off", () => {
    const msg = parseMidiMessage([0x90, 60, 0], 1.0);
    assert.equal(msg?.type, "noteOff");
  });

  test("ignora el canal", () => {
    for (let ch = 0; ch < 16; ch++) {
      const msg = parseMidiMessage([0x90 | ch, 60, 64], 0);
      assert.equal(msg?.type, "noteOn", `canal ${ch}`);
    }
  });

  test("lee el pedal de resonancia", () => {
    const down = parseMidiMessage([0xb0, 64, 127], 0);
    assert.equal(down?.type, "sustain");
    assert.equal(down!.type === "sustain" ? down.down : null, true);
    const up = parseMidiMessage([0xb0, 64, 0], 0);
    assert.equal(up!.type === "sustain" ? up.down : null, false);
  });

  test("ignora lo que no interesa", () => {
    assert.equal(parseMidiMessage([0xf8], 0), null, "reloj");
    assert.equal(parseMidiMessage([0xa0, 60, 64], 0), null, "aftertouch");
    assert.equal(parseMidiMessage([0xb0, 1, 64], 0), null, "modulacion");
    assert.equal(parseMidiMessage([0x90], 0), null, "mensaje truncado");
  });

  test("el puente se suscribe a los teclados y reenvia", () => {
    const events: string[] = [];
    const input = { id: "a", name: "Piano digital", onmidimessage: null as never };
    const access = {
      inputs: { values: () => [input][Symbol.iterator]() },
      onstatechange: null,
    };
    const bridge = new MidiKeyboardBridge(access as never, (e) => events.push(e.type), (ms) => ms / 1000);

    assert.deepEqual(bridge.connectedNames, ["Piano digital"]);
    (input.onmidimessage as never as (e: unknown) => void)({
      data: new Uint8Array([0x90, 60, 100]),
      timeStamp: 1500,
    });
    assert.deepEqual(events, ["noteOn"]);

    bridge.dispose();
    assert.equal(input.onmidimessage, null);
  });
});

describe("calibracion", () => {
  test("estima la latencia como la mediana de los golpes", () => {
    const clicks = [1, 2, 3, 4, 5, 6];
    // El usuario toca 95 ms despues de cada clic, con algo de variacion.
    const detections = clicks.map((c, i) => c + 0.095 + (i % 3 === 0 ? 0.006 : -0.004));
    const cal = estimateLatency(clicks, detections);
    assert.ok(Math.abs(cal.latencyMs - 95) < 8, `${cal.latencyMs} ms`);
    assert.ok(cal.reliable);
    assert.equal(cal.sampleCount, 6);
  });

  test("un golpe muy desviado no arrastra la mediana", () => {
    const clicks = [1, 2, 3, 4, 5, 6];
    const detections = [1.1, 2.1, 3.1, 4.1, 5.1, 6.38]; // el ultimo se fue
    const cal = estimateLatency(clicks, detections);
    assert.ok(Math.abs(cal.latencyMs - 100) < 15, `${cal.latencyMs} ms`);
  });

  test("marca como poco fiable lo que tiene demasiada dispersion", () => {
    const clicks = [1, 2, 3, 4, 5, 6];
    const detections = [1.02, 2.3, 3.05, 4.35, 5.01, 6.3];
    assert.ok(!estimateLatency(clicks, detections).reliable);
  });

  test("sin golpes no inventa una latencia", () => {
    const cal = estimateLatency([1, 2, 3], []);
    assert.equal(cal.latencyMs, 0);
    assert.ok(!cal.reliable);
    assert.equal(cal.sampleCount, 0);
  });

  test("no empareja una deteccion anterior al clic", () => {
    // La app no puede enterarse antes de que suene.
    const cal = estimateLatency([2.0], [1.5]);
    assert.equal(cal.sampleCount, 0);
  });

  test("estima la referencia de afinacion de un piano bajo", () => {
    const cal = estimateTuning([-12, -14, -11, -13, -12, -15]);
    assert.ok(Math.abs(cal.centsFrom440 - -12.5) < 1.5, `${cal.centsFrom440} cents`);
    // 440 * 2^(-12.5/1200) = 436.8 Hz
    assert.ok(Math.abs(cal.a4Hz - 436.8) < 0.6, `${cal.a4Hz} Hz`);
    assert.ok(cal.reliable);
  });

  test("el estiramiento del afinado no desvia la mediana", () => {
    // Afinado con estiramiento: los graves bajos y los agudos altos, pero el
    // centro en su sitio. La mediana recoge el centro.
    const cal = estimateTuning([-18, -9, -3, 0, 2, 5, 11, 20]);
    assert.ok(Math.abs(cal.centsFrom440 - 1) < 3, `${cal.centsFrom440} cents`);
  });

  test("descarta desviaciones imposibles", () => {
    const cal = estimateTuning([-5, -6, 400, -4, -5, -6]);
    assert.ok(Math.abs(cal.centsFrom440 - -5) < 2);
  });

  test("sin medidas se queda en 440", () => {
    const cal = estimateTuning([]);
    assert.equal(cal.a4Hz, 440);
    assert.ok(!cal.reliable);
  });
});

describe("sintetizador", () => {
  test("genera la duracion pedida", () => {
    const note = synthesizeNote(60, 0.5, { sampleRate: SR });
    assert.equal(note.length, Math.round(0.5 * SR));
  });

  test("el pico respeta la amplitud pedida", () => {
    const note = synthesizeNote(60, 0.5, { sampleRate: SR, amplitude: 0.25 });
    const peak = Math.max(...Array.from(note).map(Math.abs));
    assert.ok(Math.abs(peak - 0.25) < 1e-5, `pico ${peak}`);
  });

  test("la nota decae con el tiempo", () => {
    const note = synthesizeNote(60, 2.0, { sampleRate: SR, decaySec: 0.5 });
    const rms = (from: number, to: number) => {
      let s = 0;
      for (let i = from; i < to; i++) s += note[i]! ** 2;
      return Math.sqrt(s / (to - from));
    };
    assert.ok(rms(1000, 5000) > rms(SR, SR + 4000) * 2, "deberia decaer claramente");
  });

  test("el fundamental grave es debil, como en un piano real", () => {
    const low = synthesizeNote(28, 1.0, { sampleRate: SR }); // Mi1, 41 Hz
    const spec = spectrumOf(low, FFT_SIZE, 1000);
    const binHz = SR / FFT_SIZE;
    const f0 = midiToFreq(28);
    const atF0 = spec[Math.round(f0 / binHz)]!;
    const atF2 = spec[Math.round((2 * f0) / binHz)]!;
    assert.ok(atF2 > atF0, "el 2o parcial deberia superar al fundamental");
  });

  test("la mezcla no satura", () => {
    const mix = synthesizeMix(
      [60, 64, 67, 72, 76].map((midi) => ({ midi, atSec: 0 })),
      1.0,
      { sampleRate: SR },
    );
    const peak = Math.max(...Array.from(mix).map(Math.abs));
    assert.ok(peak <= 1.0, `pico ${peak}`);
  });

  test("el ruido es reproducible", () => {
    assert.deepEqual(Array.from(whiteNoise(10, 0.1, 42)), Array.from(whiteNoise(10, 0.1, 42)));
    assert.notDeepEqual(Array.from(whiteNoise(10, 0.1, 1)), Array.from(whiteNoise(10, 0.1, 2)));
  });
});

describe("el microfono oye un piano tocado flojo", () => {
  const SR = 48000;
  const SECUENCIA = [60, 64, 67, 72];

  /** La pieza de siempre, a un volumen dado y con ruido de sala encima. */
  function comoUnMicrofono(ganancia: number, ruido: number): Float32Array {
    const base = synthesizeMix(
      SECUENCIA.map((midi, i) => ({ midi, atSec: 0.5 + i * 0.5, durationSec: 0.45 })),
      0.5 + SECUENCIA.length * 0.5 + 0.3,
      { sampleRate: SR },
    );
    const salida = new Float32Array(base.length);
    // Ruido sordo y reproducible: el mismo en cada ejecucion, para que una
    // prueba de sensibilidad no falle una vez de cada veinte.
    let semilla = 12345;
    const aleatorio = (): number => {
      semilla = (semilla * 1103515245 + 12345) & 0x7fffffff;
      return semilla / 0x7fffffff;
    };
    for (let i = 0; i < base.length; i += 1) {
      salida[i] = base[i]! * ganancia + (aleatorio() * 2 - 1) * ruido;
    }
    return salida;
  }

  /** Tal y como lo construye la app: sin tocar los umbrales. */
  function alturasOidas(audio: Float32Array): number[] {
    const det = new MicrophoneNoteDetector({ sampleRate: SR, a4: 440 });
    const notas: number[] = [];
    for (let i = 0; i + 128 <= audio.length; i += 128) {
      for (const n of det.process(audio.subarray(i, i + 128))) notas.push(n.midi);
    }
    return [...new Set(notas)];
  }

  /**
   * El fallo que motivo todo esto: el umbral de ruido era una constante, y un
   * iPad a un par de metros de un piano acustico queda por debajo. No fallaba:
   * se callaba, que es peor. Medido, el corte estaba en 0,024 de RMS; a 0,005
   * de ganancia no se oia absolutamente nada, a ninguna altura.
   */
  test("un piano flojo en una sala normal se oye entero", () => {
    for (const ganancia of [0.3, 0.1, 0.03, 0.01, 0.005]) {
      const oidas = alturasOidas(comoUnMicrofono(ganancia, 1e-4));
      for (const esperada of SECUENCIA) {
        assert.ok(
          oidas.includes(esperada),
          `a ganancia ${ganancia} falta ${esperada}; se oyo ${oidas.join(",") || "nada"}`,
        );
      }
    }
  });

  test("bajar el umbral no hace que el detector persiga ruido", () => {
    const silencio = new Float32Array(SR * 2);
    assert.equal(alturasOidas(silencio).length, 0, "detecto algo en silencio digital");

    for (const nivel of [1e-3, 0.02]) {
      const ruido = new Float32Array(SR * 2);
      let semilla = 999;
      for (let i = 0; i < ruido.length; i += 1) {
        semilla = (semilla * 1103515245 + 12345) & 0x7fffffff;
        ruido[i] = (semilla / 0x7fffffff - 0.5) * 2 * nivel;
      }
      assert.equal(alturasOidas(ruido).length, 0, `detecto notas en ruido de nivel ${nivel}`);
    }
  });

  test("el umbral se adapta hacia abajo, nunca hacia arriba", () => {
    // El techo es el valor de siempre: donde antes se oia, se sigue oyendo.
    assert.equal(DEFAULT_DETECTOR_OPTIONS.noiseFloorRms, 0.002);
    assert.ok(
      DEFAULT_DETECTOR_OPTIONS.noiseFloorAbsolute < DEFAULT_DETECTOR_OPTIONS.noiseFloorRms,
      "el suelo absoluto tiene que quedar por debajo del techo",
    );
  });
});
