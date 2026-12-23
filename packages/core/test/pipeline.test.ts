import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { labelChord } from "../dist/chords.js";
import { buildSections } from "../dist/sections.js";
import { assignDifficultyLevels, octaveShiftToFit } from "../dist/arrangement.js";
import {
  beatsToSeconds,
  estimateTempo,
  inferGrid,
  secondsToBeats,
  snapBeats,
  SUBDIVISIONS,
} from "../dist/quantize.js";
import { buildSong } from "../dist/build-song.js";
import {
  Difficulty,
  Hand,
  SourceKind,
  type RawNote,
  type ScoreNote,
  type SongMeta,
  type TranscriptionResult,
} from "../dist/types.js";

const META: SongMeta = {
  id: "t",
  title: "Prueba",
  source: { kind: SourceKind.AudioUpload, reference: "t.mp3" },
  createdAt: new Date(0).toISOString(),
};

function raw(midi: number, onsetSec: number, dur = 0.45, confidence = 0.9): RawNote {
  return { midi, onsetSec, offsetSec: onsetSec + dur, velocity: 80, confidence };
}

describe("rejilla ritmica", () => {
  test("segundos y negras son inversos", () => {
    for (const [t, bpm, off] of [[1, 120, 0], [3.5, 90, 0.25], [10, 144, 1.1]] as const) {
      const b = secondsToBeats(t, bpm, off);
      assert.ok(Math.abs(beatsToSeconds(b, bpm, off) - t) < 1e-12);
    }
  });

  test("a 120 bpm, una negra dura medio segundo", () => {
    assert.equal(secondsToBeats(0.5, 120, 0), 1);
    assert.equal(secondsToBeats(2.0, 120, 0), 4);
  });

  test("el ajuste pega a la rejilla lo que esta cerca", () => {
    const o = { grid: 0.25, strength: 1, tolerance: 0.5, minDurationBeats: 0.125 };
    assert.ok(Math.abs(snapBeats(1.02, o) - 1.0) < 1e-9);
    assert.ok(Math.abs(snapBeats(1.22, o) - 1.25) < 1e-9);
  });

  test("lo que cae a medio camino se deja en paz", () => {
    // A 0.125 de una rejilla de 0.25, la nota esta justo en la frontera: moverla
    // seria inventarse el ritmo.
    const o = { grid: 0.25, strength: 1, tolerance: 0.4, minDurationBeats: 0.125 };
    assert.equal(snapBeats(1.125, o), 1.125);
  });

  test("una fuerza menor que 1 conserva algo de sensacion humana", () => {
    const o = { grid: 0.25, strength: 0.5, tolerance: 0.5, minDurationBeats: 0.125 };
    assert.ok(Math.abs(snapBeats(1.04, o) - 1.02) < 1e-9);
  });

  test("la subdivision se infiere de los ataques", () => {
    const corcheas = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5];
    assert.equal(inferGrid(corcheas, [SUBDIVISIONS.eighth, SUBDIVISIONS.sixteenth]), SUBDIVISIONS.eighth);

    const tresillos = [0, 1 / 3, 2 / 3, 1, 4 / 3, 5 / 3, 2];
    const g = inferGrid(tresillos, [SUBDIVISIONS.eighth, SUBDIVISIONS.tripletEighth]);
    assert.equal(g, SUBDIVISIONS.tripletEighth);
  });

  test("la penalizacion por finura evita que gane siempre la rejilla mas fina", () => {
    // Negras limpias: sin penalizacion, una rejilla de fusas las explicaria
    // igual de bien y ganaria por capricho del redondeo.
    const negras = [0, 1, 2, 3, 4, 5, 6, 7];
    assert.equal(inferGrid(negras), SUBDIVISIONS.quarter);
  });

  test("el tempo se estima de ataques regulares", () => {
    // Negras exactas a 100 bpm = una cada 0.6 s.
    const notes = Array.from({ length: 16 }, (_, i) => raw(60, 0.6 * i));
    const { tempoBpm } = estimateTempo(notes, { minBpm: 60, maxBpm: 180, stepBpm: 0.5 });
    // Un multiplo o submultiplo tambien explica los ataques; lo que importa es
    // que la rejilla resultante caiga sobre ellos.
    const ratio = tempoBpm / 100;
    assert.ok(
      [0.5, 1, 2].some((r) => Math.abs(ratio - r) < 0.02),
      `tempo estimado ${tempoBpm}, esperaba 100 o un multiplo`,
    );
  });

  test("el desfase del primer tiempo cae sobre el primer ataque", () => {
    const notes = Array.from({ length: 12 }, (_, i) => raw(60, 1.3 + 0.5 * i));
    const { downbeatOffsetSec } = estimateTempo(notes);
    assert.ok(Math.abs(downbeatOffsetSec - 1.3) < 0.1, `desfase ${downbeatOffsetSec}`);
  });
});

describe("etiquetado de acordes", () => {
  test("triadas mayores y menores", () => {
    assert.equal(labelChord([60, 64, 67]), "C");
    assert.equal(labelChord([57, 60, 64]), "Am");
    assert.equal(labelChord([62, 65, 69]), "Dm");
  });

  test("cuatriadas", () => {
    assert.equal(labelChord([55, 59, 62, 65]), "G7");
    assert.equal(labelChord([60, 64, 67, 71]), "Cmaj7");
    assert.equal(labelChord([57, 60, 64, 67]), "Am7");
  });

  test("una inversion se marca con la nota del bajo", () => {
    // Do mayor con Mi en el bajo.
    assert.equal(labelChord([64, 67, 72]), "C/E");
  });

  test("menos de tres notas no se etiqueta", () => {
    assert.equal(labelChord([60]), undefined);
    assert.equal(labelChord([60, 67]), undefined);
  });

  test("los duplicados por octava no cuentan como notas distintas", () => {
    assert.equal(labelChord([60, 72, 84]), undefined, "tres Do son un Do");
  });
});

describe("troceado en secciones", () => {
  const beatsToSec = (b: number) => b * 0.5; // 120 bpm

  test("una pieza de 16 compases se trocea en partes practicables", () => {
    const notes: ScoreNote[] = [];
    for (let m = 0; m < 16; m++) {
      for (let b = 0; b < 4; b++) {
        notes.push(makeScoreNote(notes.length, 60 + b, m * 4 + b, 1));
      }
    }
    const sections = buildSections(notes, 4, beatsToSec);
    assert.ok(sections.length >= 2, "deberia haber varias secciones");
    for (const s of sections) {
      const len = (s.endBeat - s.startBeat) / 4;
      assert.ok(len >= 2 && len <= 8, `seccion de ${len} compases`);
    }
    // Las secciones cubren la pieza sin huecos ni solapes.
    for (let i = 0; i + 1 < sections.length; i++) {
      assert.equal(sections[i]!.endBeat, sections[i + 1]!.startBeat);
    }
    assert.equal(sections[0]!.startBeat, 0);
  });

  test("los cortes caen donde la musica respira", () => {
    // Cuatro compases de notas, un compas de silencio, cuatro mas. El corte
    // natural esta en el compas 5.
    const notes: ScoreNote[] = [];
    for (let m = 0; m < 4; m++)
      for (let b = 0; b < 4; b++) notes.push(makeScoreNote(notes.length, 60, m * 4 + b, 1));
    for (let m = 5; m < 9; m++)
      for (let b = 0; b < 4; b++) notes.push(makeScoreNote(notes.length, 67, m * 4 + b, 1));

    const sections = buildSections(notes, 4, beatsToSec);
    const boundaries = sections.map((s) => s.startMeasure);
    assert.ok(boundaries.includes(5), `cortes en compases ${boundaries.join(",")}`);
  });

  test("los compases humanos son 1-based y encadenan", () => {
    const notes: ScoreNote[] = [];
    for (let m = 0; m < 8; m++)
      for (let b = 0; b < 4; b++) notes.push(makeScoreNote(notes.length, 60, m * 4 + b, 1));
    const sections = buildSections(notes, 4, beatsToSec);
    assert.equal(sections[0]!.startMeasure, 1);
    for (let i = 0; i + 1 < sections.length; i++) {
      assert.equal(sections[i]!.endMeasure + 1, sections[i + 1]!.startMeasure);
    }
  });

  test("la dificultad relativa se normaliza dentro de la pieza", () => {
    const notes: ScoreNote[] = [];
    // Compases 1-4: una nota por compas. Compases 5-8: ocho por compas.
    for (let m = 0; m < 4; m++) notes.push(makeScoreNote(notes.length, 60, m * 4, 4));
    for (let m = 4; m < 8; m++)
      for (let k = 0; k < 8; k++) notes.push(makeScoreNote(notes.length, 60 + k, m * 4 + k * 0.5, 0.5));

    const sections = buildSections(notes, 4, beatsToSec);
    const scores = sections.map((s) => s.difficultyScore);
    assert.ok(Math.min(...scores) >= 0 && Math.max(...scores) <= 1);
    assert.ok(scores[0]! < scores[scores.length - 1]!, "la parte densa debe puntuar mas");
  });

  test("sin notas no hay secciones", () => {
    assert.deepEqual(buildSections([], 4, beatsToSec), []);
  });
});

describe("niveles de arreglo", () => {
  test("en facil sobrevive la melodia de la derecha y el bajo de la izquierda", () => {
    const notes: ScoreNote[] = [
      makeScoreNote(0, 48, 0, 1, Hand.Left, 0),
      makeScoreNote(1, 55, 0, 1, Hand.Left, 0),
      makeScoreNote(2, 60, 0, 1, Hand.Right, 0),
      makeScoreNote(3, 64, 0, 1, Hand.Right, 0),
      makeScoreNote(4, 67, 0, 1, Hand.Right, 0),
    ];
    assignDifficultyLevels(notes);
    // Derecha: la mas aguda (67) es la melodia.
    assert.equal(notes[4]!.minDifficulty, Difficulty.Easy);
    // Izquierda: la mas grave (48) es el bajo.
    assert.equal(notes[0]!.minDifficulty, Difficulty.Easy);
    // Y en cada mano hay exactamente una nota de nivel facil.
    const easyRight = notes.filter((n) => n.hand === Hand.Right && n.minDifficulty === Difficulty.Easy);
    assert.equal(easyRight.length, 1);
  });

  test("en intermedio aparece una segunda voz por mano", () => {
    const notes: ScoreNote[] = [
      makeScoreNote(0, 60, 0, 1, Hand.Right, 0),
      makeScoreNote(1, 64, 0, 1, Hand.Right, 0),
      makeScoreNote(2, 67, 0, 1, Hand.Right, 0),
    ];
    assignDifficultyLevels(notes);
    const levels = notes.map((n) => n.minDifficulty);
    assert.equal(levels.filter((l) => l === Difficulty.Easy).length, 1);
    assert.equal(levels.filter((l) => l === Difficulty.Intermediate).length, 1);
  });

  test("ningun evento se queda sin ninguna nota en facil", () => {
    const notes: ScoreNote[] = [
      makeScoreNote(0, 60, 0, 1, Hand.Right, 0),
      makeScoreNote(1, 62, 1, 1, Hand.Right, 1),
      makeScoreNote(2, 64, 2, 1, Hand.Right, 2),
    ];
    assignDifficultyLevels(notes);
    for (const ev of [0, 1, 2]) {
      const inEvent = notes.filter((n) => n.eventIndex === ev);
      assert.ok(
        inEvent.some((n) => n.minDifficulty === Difficulty.Easy),
        `el evento ${ev} se queda vacio en facil`,
      );
    }
  });

  test("el desplazamiento por octavas encaja la pieza en un teclado corto", () => {
    // Pieza en 72-96, teclado de 49 teclas desde Do2 (36) hasta Do6 (84).
    const shift = octaveShiftToFit(72, 84, 36, 84);
    assert.equal(shift, 0, "ya cabe");
    const shiftDown = octaveShiftToFit(84, 96, 36, 84);
    assert.equal(shiftDown, -1, "hay que bajar una octava");
  });
});

describe("pipeline completo", () => {
  /** Dos compases de 4/4 a 120 bpm: bajo en la izquierda, melodia en la derecha. */
  function sampleTranscription(): TranscriptionResult {
    const notes: RawNote[] = [];
    for (let m = 0; m < 4; m++) {
      const t0 = m * 2.0; // un compas = 2 s a 120 bpm
      notes.push(raw(36, t0, 1.9));           // bajo largo
      notes.push(raw(43, t0, 1.9));           // quinta
      // Melodia en corcheas.
      const melody = [72, 74, 76, 77, 76, 74, 72, 71];
      melody.forEach((midi, i) => notes.push(raw(midi, t0 + i * 0.25, 0.22)));
    }
    return {
      notes,
      tempoBpm: 120,
      timeSignature: [4, 4],
      downbeatOffsetSec: 0,
      keyRoot: 0,
      keyIsMinor: false,
      sustainPedal: [],
      model: "test-model",
    };
  }

  test("produce una cancion coherente de punta a punta", () => {
    const song = buildSong(sampleTranscription(), META);

    assert.ok(song.notes.length > 0);
    assert.equal(song.provenance.transcriptionModel, "test-model");
    assert.equal(song.tempoBpm, 120);

    // Toda nota tiene mano, dedo, seccion y evento validos.
    for (const n of song.notes) {
      assert.ok(n.hand === Hand.Left || n.hand === Hand.Right, `nota ${n.id} sin mano`);
      assert.ok(n.finger >= 1 && n.finger <= 5, `nota ${n.id} dedo ${n.finger}`);
      assert.ok(n.sectionIndex >= 0 && n.sectionIndex < song.sections.length);
      assert.ok(n.eventIndex >= 0 && n.eventIndex < song.events.length);
      assert.ok(n.endSec > n.startSec, `nota ${n.id} dura cero`);
      assert.ok(n.noteName.length > 0);
    }

    // El bajo va a la izquierda y la melodia a la derecha.
    const bass = song.notes.filter((n) => n.midi === 36);
    assert.ok(bass.every((n) => n.hand === Hand.Left), "el bajo deberia ir a la izquierda");
    const melody = song.notes.filter((n) => n.midi >= 71);
    assert.ok(melody.every((n) => n.hand === Hand.Right), "la melodia deberia ir a la derecha");
  });

  test("los eventos agrupan los ataques simultaneos", () => {
    const song = buildSong(sampleTranscription(), META);
    // En cada compas, el bajo, la quinta y la primera corchea atacan juntos.
    const first = song.events[0]!;
    const midis = first.noteIds.map((id) => song.notes.find((n) => n.id === id)!.midi).sort((a, b) => a - b);
    assert.deepEqual(midis, [36, 43, 72]);
  });

  test("filtra el ruido por confianza y por duracion", () => {
    const t = sampleTranscription();
    t.notes.push(raw(90, 0.1, 0.4, 0.2));   // confianza baja
    t.notes.push(raw(91, 0.2, 0.01, 0.95)); // demasiado corta
    const song = buildSong(t, META, { minConfidence: 0.5, minDurationSec: 0.04 });
    assert.ok(!song.notes.some((n) => n.midi === 90), "la nota poco fiable deberia caer");
    assert.ok(!song.notes.some((n) => n.midi === 91), "la nota demasiado corta deberia caer");
  });

  test("descarta notas fuera de las 88 teclas", () => {
    const t = sampleTranscription();
    t.notes.push(raw(12, 0.1));
    t.notes.push(raw(120, 0.1));
    const song = buildSong(t, META);
    assert.ok(song.notes.every((n) => n.midi >= 21 && n.midi <= 108));
  });

  test("funde los dobles ataques sobre la misma nota", () => {
    const t = sampleTranscription();
    // El detector dispara dos veces sobre el mismo bajo, con 20 ms de diferencia.
    t.notes.push(raw(36, 0.02, 1.5));
    const song = buildSong(t, META);
    const atZero = song.notes.filter((n) => n.midi === 36 && n.startSec < 0.5);
    assert.equal(atZero.length, 1, "el doble ataque deberia fundirse en una nota");
  });

  test("una transcripcion vacia no revienta", () => {
    const song = buildSong(
      {
        notes: [],
        tempoBpm: 100,
        timeSignature: [4, 4],
        downbeatOffsetSec: 0,
        keyRoot: 0,
        keyIsMinor: false,
        sustainPedal: [],
        model: "m",
      },
      META,
    );
    assert.equal(song.notes.length, 0);
    assert.equal(song.sections.length, 0);
    assert.equal(song.durationSec, 0);
  });

  test("es determinista", () => {
    const a = buildSong(sampleTranscription(), META);
    const b = buildSong(sampleTranscription(), META);
    assert.deepEqual(
      a.notes.map((n) => [n.midi, n.hand, n.finger, n.eventIndex]),
      b.notes.map((n) => [n.midi, n.hand, n.finger, n.eventIndex]),
    );
  });
});

function makeScoreNote(
  id: number,
  midi: number,
  startBeat: number,
  durationBeats: number,
  hand: Hand = Hand.Right,
  eventIndex = id,
): ScoreNote {
  return {
    id,
    midi,
    startSec: startBeat * 0.5,
    endSec: (startBeat + durationBeats) * 0.5,
    startBeat,
    durationBeats,
    velocity: 80,
    hand,
    finger: 1,
    sectionIndex: 0,
    eventIndex,
    noteName: String(midi),
    minDifficulty: Difficulty.Original,
  };
}
