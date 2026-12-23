import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  A4_MIDI,
  DEFAULT_A4,
  centsBetween,
  centsFromNearestNote,
  clampToPiano,
  freqToMidi,
  freqToMidiFloat,
  harmonicMidis,
  isBlackKey,
  isOnPiano,
  keyPrefersFlats,
  midiToFreq,
  noteName,
  octaveOf,
  pitchClass,
  whiteKeyIndex,
} from "../dist/pitch.js";

describe("conversion altura <-> frecuencia", () => {
  test("las referencias canonicas del piano", () => {
    assert.equal(midiToFreq(A4_MIDI), 440);
    assert.equal(Math.round(midiToFreq(21)), 28); // A0 = 27.5 Hz
    assert.equal(Math.round(midiToFreq(108) * 10) / 10, 4186.0); // C8
    assert.ok(Math.abs(midiToFreq(60) - 261.6256) < 1e-3); // C4
  });

  test("ida y vuelta es exacta en las 88 teclas", () => {
    for (let m = 21; m <= 108; m++) {
      assert.equal(freqToMidi(midiToFreq(m)), m, `MIDI ${m}`);
    }
  });

  test("una octava es exactamente el doble de frecuencia", () => {
    for (let m = 21; m <= 96; m++) {
      assert.ok(Math.abs(midiToFreq(m + 12) / midiToFreq(m) - 2) < 1e-12);
    }
  });

  test("un semitono son 100 cents en todo el teclado", () => {
    for (let m = 21; m < 108; m++) {
      const c = centsBetween(midiToFreq(m + 1), midiToFreq(m));
      assert.ok(Math.abs(c - 100) < 1e-9, `MIDI ${m}: ${c} cents`);
    }
  });

  test("la desviacion en cents siempre cae en (-50, 50]", () => {
    for (let m = 21; m <= 108; m++) {
      for (const offset of [-49, -25, 0, 25, 49]) {
        const f = midiToFreq(m + offset / 100);
        const cents = centsFromNearestNote(f);
        assert.ok(Math.abs(cents) <= 50 + 1e-9, `MIDI ${m}+${offset}c -> ${cents}`);
        assert.ok(Math.abs(cents - offset) < 1e-6, `esperaba ${offset}c, obtuve ${cents}c`);
      }
    }
  });

  test("una referencia de afinacion distinta desplaza todo el teclado", () => {
    // Un piano afinado a 442 Hz: un La4 real de 442 Hz debe leerse como La4
    // exacto si el detector usa 442 de referencia, y como +7.85 cents si usa 440.
    assert.equal(freqToMidi(442, 442), A4_MIDI);
    assert.ok(Math.abs(centsFromNearestNote(442, DEFAULT_A4) - 7.85) < 0.01);
    assert.equal(centsFromNearestNote(442, 442), 0);
  });

  test("frecuencias invalidas no revientan", () => {
    assert.ok(Number.isNaN(freqToMidiFloat(0)));
    assert.ok(Number.isNaN(freqToMidiFloat(-100)));
  });
});

describe("geometria del teclado", () => {
  test("las teclas negras son las cinco de siempre", () => {
    const blacks = [61, 63, 66, 68, 70].map(isBlackKey);
    assert.deepEqual(blacks, [true, true, true, true, true]);
    const whites = [60, 62, 64, 65, 67, 69, 71].map(isBlackKey);
    assert.deepEqual(whites, [false, false, false, false, false, false, false]);
  });

  test("hay 52 blancas y 36 negras en las 88 teclas", () => {
    let black = 0;
    let white = 0;
    for (let m = 21; m <= 108; m++) (isBlackKey(m) ? black++ : white++);
    assert.equal(white, 52);
    assert.equal(black, 36);
  });

  test("octava cientifica: Do4 es MIDI 60", () => {
    assert.equal(octaveOf(60), 4);
    assert.equal(octaveOf(21), 0);
    assert.equal(octaveOf(108), 8);
    assert.equal(pitchClass(60), 0);
    assert.equal(pitchClass(69), 9);
  });

  test("el indice de blanca crece de una en una por cada blanca", () => {
    const whites = [];
    for (let m = 60; m <= 72; m++) if (!isBlackKey(m)) whites.push(whiteKeyIndex(m));
    // Do4 Re4 Mi4 Fa4 Sol4 La4 Si4 Do5 -> ocho blancas consecutivas.
    assert.deepEqual(
      whites.map((w) => w - whites[0]),
      [0, 1, 2, 3, 4, 5, 6, 7],
    );
  });

  test("el rango del piano", () => {
    assert.ok(isOnPiano(21) && isOnPiano(108));
    assert.ok(!isOnPiano(20) && !isOnPiano(109));
    assert.ok(!isOnPiano(60.5));
    assert.equal(clampToPiano(10), 21);
    assert.equal(clampToPiano(200), 108);
  });
});

describe("nombres de nota", () => {
  test("tonalidades con sostenidos y con bemoles", () => {
    assert.ok(keyPrefersFlats(5, false), "Fa mayor lleva bemoles");
    assert.ok(keyPrefersFlats(10, false), "Sib mayor lleva bemoles");
    assert.ok(!keyPrefersFlats(7, false), "Sol mayor lleva sostenidos");
    assert.ok(!keyPrefersFlats(0, false), "Do mayor no lleva nada");
    assert.ok(keyPrefersFlats(0, true), "Do menor lleva bemoles");
  });

  test("la misma tecla negra se nombra segun la tonalidad", () => {
    // MIDI 66 en Sol mayor es Fa#4; en Reb mayor es Solb4.
    assert.equal(noteName(66, { keyRoot: 7, keyIsMinor: false }), "Fa#4");
    assert.equal(noteName(66, { keyRoot: 1, keyIsMinor: false }), "Solb4");
  });

  test("notacion inglesa y latina", () => {
    assert.equal(noteName(60, { naming: "english" }), "C4");
    assert.equal(noteName(60, { naming: "latin" }), "Do4");
    assert.equal(noteName(60, { naming: "latin", withOctave: false }), "Do");
  });
});

describe("serie armonica", () => {
  test("los parciales caen donde dicta la fisica", () => {
    const h = harmonicMidis(60, 8);
    // 2o parcial = octava justa (+12), 3o = 12a justa (+19.02), 4o = +24.
    assert.ok(Math.abs(h[1]! - 72) < 1e-9);
    assert.ok(Math.abs(h[2]! - 79.0196) < 1e-3);
    assert.ok(Math.abs(h[3]! - 84) < 1e-9);
    // El 7o parcial es la septima armonica, 31 cents por debajo de la menor.
    assert.ok(Math.abs(h[6]! - (60 + 33.688)) < 1e-2);
  });
});
