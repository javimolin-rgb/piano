import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { EventMatcher, TimingGrade, judgeTiming, scaleWindows } from "../dist/matcher.js";
import { PracticeEngine } from "../dist/practice.js";
import {
  Difficulty,
  Hand,
  HandFilter,
  InputSource,
  NoteJudgement,
  PracticeMode,
  SourceKind,
  type PlayedNote,
  type ScoreNote,
  type Song,
} from "../dist/types.js";

function played(midi: number, timeSec: number, extra: Partial<PlayedNote> = {}): PlayedNote {
  return {
    midi,
    timeSec,
    velocity: 80,
    confidence: 1,
    source: InputSource.Midi,
    ...extra,
  };
}

/**
 * Construye una cancion de prueba a partir de eventos [tiempo, ...alturas].
 * Las notas por debajo del Do4 van a la izquierda, el resto a la derecha.
 */
function makeSong(events: Array<[number, ...number[]]>, tempoBpm = 120): Song {
  const notes: ScoreNote[] = [];
  let id = 0;
  events.forEach(([startSec, ...midis], eventIndex) => {
    for (const midi of midis) {
      notes.push({
        id: id++,
        midi,
        startSec,
        endSec: startSec + 0.4,
        startBeat: (startSec * tempoBpm) / 60,
        durationBeats: 0.5,
        velocity: 80,
        hand: midi < 60 ? Hand.Left : Hand.Right,
        finger: 1,
        sectionIndex: 0,
        eventIndex,
        noteName: String(midi),
        minDifficulty: Difficulty.Easy,
      });
    }
  });

  return {
    meta: {
      id: "test",
      title: "Prueba",
      source: { kind: SourceKind.Midi, reference: "test" },
      createdAt: new Date(0).toISOString(),
    },
    tempoBpm,
    timeSignature: [4, 4],
    keyRoot: 0,
    keyIsMinor: false,
    notes,
    events: events.map(([startSec, ...midis], i) => ({
      index: i,
      startSec,
      startBeat: (startSec * tempoBpm) / 60,
      noteIds: notes.filter((n) => n.eventIndex === i).map((n) => n.id),
    })),
    sections: [
      {
        index: 0,
        label: "Todo",
        startBeat: 0,
        endBeat: 1000,
        startSec: 0,
        endSec: 1000,
        startMeasure: 1,
        endMeasure: 100,
        noteDensity: 1,
        difficultyScore: 0.5,
      },
    ],
    lowestMidi: Math.min(...notes.map((n) => n.midi)),
    highestMidi: Math.max(...notes.map((n) => n.midi)),
    durationSec: Math.max(...notes.map((n) => n.endSec)),
    provenance: { transcriptionModel: "test", pipelineVersion: "test" },
  };
}

describe("ventanas de tolerancia", () => {
  test("clasifica la desviacion en los tramos esperados", () => {
    assert.equal(judgeTiming(0), TimingGrade.Perfect);
    assert.equal(judgeTiming(-40), TimingGrade.Perfect);
    assert.equal(judgeTiming(70), TimingGrade.Great);
    assert.equal(judgeTiming(-120), TimingGrade.Good);
    assert.equal(judgeTiming(200), TimingGrade.Late);
    assert.equal(judgeTiming(400), TimingGrade.Miss);
  });

  test("es simetrica: adelantarse y atrasarse puntuan igual", () => {
    for (const d of [10, 60, 120, 200, 400]) {
      assert.equal(judgeTiming(d), judgeTiming(-d), `+-${d} ms`);
    }
  });

  test("a mitad de velocidad las ventanas se ensanchan, a doble se estrechan", () => {
    const slow = scaleWindows({ perfectMs: 50, greatMs: 90, goodMs: 150, missMs: 250 }, 0.5);
    assert.equal(slow.perfectMs, 100);
    const fast = scaleWindows({ perfectMs: 50, greatMs: 90, goodMs: 150, missMs: 250 }, 2);
    assert.equal(fast.perfectMs, 25);
  });

  test("el ensanchado esta acotado a velocidades extremas", () => {
    const crawl = scaleWindows({ perfectMs: 50, greatMs: 90, goodMs: 150, missMs: 250 }, 0.05);
    assert.equal(crawl.perfectMs, 100, "no pasa de x2 aunque la velocidad sea 0.05");
  });
});

describe("emparejado de un evento", () => {
  test("un acorde se acepta en cualquier orden", () => {
    const m = new EventMatcher([60, 64, 67], 1.0);
    assert.equal(m.offer(played(67, 1.0)).judgement, NoteJudgement.Hit);
    assert.equal(m.offer(played(60, 1.02)).judgement, NoteJudgement.Hit);
    assert.ok(!m.isComplete, "aun falta una nota");
    const last = m.offer(played(64, 1.04));
    assert.ok(last.completesEvent);
    assert.ok(m.isComplete);
  });

  test("una nota ajena al acorde se marca como extra sin bloquear", () => {
    const m = new EventMatcher([60, 64, 67], 1.0);
    const r = m.offer(played(61, 1.0));
    assert.equal(r.judgement, NoteJudgement.Extra);
    assert.equal(m.extraNotes.length, 1);
    assert.deepEqual(m.pending.sort((a, b) => a - b), [60, 64, 67]);
  });

  test("repetir la misma nota no completa el acorde", () => {
    const m = new EventMatcher([60, 64], 1.0);
    m.offer(played(60, 1.0));
    const again = m.offer(played(60, 1.1));
    assert.equal(again.judgement, NoteJudgement.Extra, "el segundo Do no cuenta por el Mi");
    assert.ok(!m.isComplete);
  });

  test("las notas poco fiables se descartan en silencio, sin penalizar", () => {
    const m = new EventMatcher([60], 1.0, { minConfidence: 0.5 });
    const r = m.offer(played(75, 1.0, { confidence: 0.2 }));
    assert.equal(r.judgement, NoteJudgement.Pending);
    assert.equal(m.extraNotes.length, 0, "el ruido de sala no debe contar como error");
  });

  test("la latencia de entrada se compensa en la marca de tiempo", () => {
    // El detector afirma la nota 80 ms tarde. Con la latencia calibrada, la
    // nota debe puntuar como perfecta pese a llegar fuera de la ventana.
    const sinCalibrar = new EventMatcher([60], 1.0, { inputLatencyMs: 0 });
    assert.equal(sinCalibrar.offer(played(60, 1.08)).grade, TimingGrade.Great);

    const calibrado = new EventMatcher([60], 1.0, { inputLatencyMs: 80 });
    const r = calibrado.offer(played(60, 1.08));
    assert.equal(r.grade, TimingGrade.Perfect);
    assert.ok(Math.abs(r.deltaMs!) < 1e-9);
  });

  test("la equivalencia de octava esta desactivada por defecto", () => {
    const estricto = new EventMatcher([60], 1.0);
    assert.equal(estricto.offer(played(72, 1.0)).judgement, NoteJudgement.Extra);

    const laxo = new EventMatcher([60], 1.0, { acceptOctaveEquivalents: true });
    assert.equal(laxo.offer(played(72, 1.0)).judgement, NoteJudgement.Hit);
  });

  test("con equivalencia de octava, la coincidencia exacta tiene prioridad", () => {
    // Se esperan Do4 y Do5. Tocar Do5 debe satisfacer Do5, no Do4.
    const m = new EventMatcher([60, 72], 1.0, { acceptOctaveEquivalents: true });
    const r = m.offer(played(72, 1.0));
    assert.equal(r.matchedMidi, 72);
    assert.deepEqual(m.pending, [60]);
  });

  test("se puede exigir solo parte del acorde", () => {
    const m = new EventMatcher([60, 64, 67, 72], 1.0, { chordCompletionRatio: 0.5 });
    assert.equal(m.requiredCount, 2);
    m.offer(played(60, 1.0));
    assert.ok(!m.isComplete);
    m.offer(played(64, 1.0));
    assert.ok(m.isComplete);
  });

  test("el grado del evento es el peor de sus notas", () => {
    const m = new EventMatcher([60, 64], 1.0);
    m.offer(played(60, 1.0));        // perfecta
    m.offer(played(64, 1.12));       // good
    assert.equal(m.eventGrade(), TimingGrade.Good);
  });
});

describe("modo espera", () => {
  test("el cursor se detiene en el evento y no avanza solo", () => {
    const song = makeSong([[1.0, 60], [2.0, 62]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Wait, countInBeats: 0 });

    e.tick(0);
    let s = e.tick(5);  // cinco segundos de reloj real
    assert.ok(s.isWaiting, "deberia estar esperando");
    assert.ok(Math.abs(s.songTimeSec - 1.0) < 1e-9, `cursor en ${s.songTimeSec}, esperado 1.0`);

    // Diez segundos mas: el cursor sigue clavado.
    s = e.tick(15);
    assert.ok(Math.abs(s.songTimeSec - 1.0) < 1e-9, "el tiempo de cancion no debe correr");
    assert.deepEqual(s.pendingMidis, [60]);
  });

  test("solo avanza cuando suena exactamente esa nota", () => {
    const song = makeSong([[1.0, 60], [2.0, 62]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Wait, countInBeats: 0 });
    e.tick(0);
    e.tick(1.0);
    assert.ok(e.state.isWaiting);

    // Nota incorrecta: no desbloquea.
    let s = e.noteOn(played(61, 1.0));
    assert.ok(s.isWaiting, "una nota incorrecta no debe desbloquear");
    assert.equal(s.stats.notesExtra, 1);

    // Otra incorrecta, de la octava equivocada: tampoco.
    s = e.noteOn(played(72, 1.1));
    assert.ok(s.isWaiting);

    // La correcta: desbloquea.
    s = e.noteOn(played(60, 1.2));
    assert.ok(!s.isWaiting, "la nota correcta debe desbloquear");
    assert.equal(s.stats.notesHit, 1);
    assert.equal(s.currentEventIndex, 1);
  });

  test("un acorde entero bloquea hasta la ultima nota", () => {
    const song = makeSong([[1.0, 60, 64, 67], [2.0, 65]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Wait, countInBeats: 0 });
    e.tick(0);
    e.tick(1.0);

    e.noteOn(played(60, 1.0));
    assert.ok(e.state.isWaiting, "falta Mi y Sol");
    e.noteOn(played(64, 1.03));
    assert.ok(e.state.isWaiting, "falta Sol");
    const s = e.noteOn(played(67, 1.06));
    assert.ok(!s.isWaiting, "con el acorde completo debe avanzar");
    assert.equal(s.stats.notesHit, 3);
  });

  test("en modo espera nunca se contabiliza un fallo", () => {
    // El cursor no se escapa, asi que no hay nada que fallar: el usuario solo
    // puede tocar notas de mas.
    const song = makeSong([[0.5, 60], [1.0, 62], [1.5, 64]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Wait, countInBeats: 0 });
    e.tick(0);
    for (let t = 0; t <= 30; t += 0.5) e.tick(t);
    assert.equal(e.state.stats.notesMissed, 0);
  });

  test("las notas tocadas justo antes del evento se guardan y se aplican", () => {
    const song = makeSong([[1.0, 60], [2.0, 62]]);
    const e = new PracticeEngine(song, {
      mode: PracticeMode.Wait,
      countInBeats: 0,
      matcher: { prefireWindowSec: 0.35 },
    });
    e.tick(0);
    e.tick(0.8); // el cursor aun no llego al evento

    // El usuario se adelanta 200 ms.
    e.noteOn(played(60, 0.8));
    assert.equal(e.state.stats.notesHit, 0, "aun no se ha aplicado");

    const s = e.tick(1.0);
    assert.equal(s.stats.notesHit, 1, "el preataque debe aplicarse al activarse el evento");
    assert.ok(!s.isWaiting);
  });

  test("un preataque demasiado antiguo se descarta", () => {
    const song = makeSong([[2.0, 60]]);
    const e = new PracticeEngine(song, {
      mode: PracticeMode.Wait,
      countInBeats: 0,
      matcher: { prefireWindowSec: 0.2 },
    });
    e.tick(0);
    e.tick(0.5);
    e.noteOn(played(60, 0.5)); // 1.5 s antes del evento: fuera de la ventana
    const s = e.tick(2.0);
    assert.equal(s.stats.notesHit, 0);
    assert.ok(s.isWaiting, "deberia seguir esperando");
  });

  test("la velocidad no afecta a que notas se esperan, solo a cuando llegan", () => {
    for (const speed of [0.25, 0.5, 1, 2]) {
      const song = makeSong([[1.0, 60], [2.0, 62], [3.0, 64]]);
      const e = new PracticeEngine(song, {
        mode: PracticeMode.Wait,
        countInBeats: 0,
        speed,
      });
      e.tick(0);
      let t = 0;
      const seen: number[] = [];
      // El presupuesto de iteraciones se escala con la velocidad: a 0.25x hacen
      // falta cuatro veces mas tiempo de reloj para recorrer la misma musica.
      const steps = Math.ceil(60 / speed);
      for (let i = 0; i < steps; i++) {
        t += 0.1;
        const s = e.tick(t);
        if (s.isWaiting && s.pendingMidis.length > 0) {
          const midi = s.pendingMidis[0]!;
          if (seen[seen.length - 1] !== midi) seen.push(midi);
          e.noteOn(played(midi, s.songTimeSec));
        }
        if (s.finished) break;
      }
      assert.deepEqual(seen, [60, 62, 64], `velocidad ${speed}`);
    }
  });
});

describe("modo seguimiento", () => {
  test("el tiempo corre y las notas no tocadas se fallan", () => {
    const song = makeSong([[1.0, 60], [2.0, 62]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Follow, countInBeats: 0 });
    e.tick(0);
    const s = e.tick(4);
    assert.ok(!s.isWaiting, "el modo seguimiento no espera");
    assert.ok(s.songTimeSec >= 3.9, `el cursor debe avanzar, esta en ${s.songTimeSec}`);
    assert.equal(s.stats.notesMissed, 2);
    assert.equal(s.stats.notesHit, 0);
  });

  test("una nota dentro de la ventana cuenta como acierto", () => {
    const song = makeSong([[1.0, 60], [2.0, 62]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Follow, countInBeats: 0 });
    e.tick(0);
    e.tick(1.0);
    const s = e.noteOn(played(60, 1.0));
    assert.equal(s.stats.notesHit, 1);
    assert.equal(s.stats.grades.perfect, 1);
  });

  test("los veredictos quedan registrados por nota para pintar el piano roll", () => {
    const song = makeSong([[1.0, 60], [2.0, 62]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Follow, countInBeats: 0 });
    e.tick(0);
    e.tick(1.0);
    e.noteOn(played(60, 1.0));
    const s = e.tick(4);
    assert.equal(s.judgements.get(0), NoteJudgement.Hit);
    assert.equal(s.judgements.get(1), NoteJudgement.Missed);
  });
});

describe("practica por manos", () => {
  test("practicando la derecha solo se esperan sus notas", () => {
    const song = makeSong([[1.0, 48, 72], [2.0, 50, 74]]);
    const e = new PracticeEngine(song, {
      mode: PracticeMode.Wait,
      handFilter: HandFilter.RightOnly,
      countInBeats: 0,
    });
    e.tick(0);
    e.tick(1.0);
    assert.deepEqual(e.state.pendingMidis, [72]);

    const s = e.noteOn(played(72, 1.0));
    assert.ok(!s.isWaiting, "con la nota de la derecha basta");
  });

  test("la mano que no se practica se devuelve como acompanamiento", () => {
    const song = makeSong([[1.0, 48, 72], [2.0, 50, 74]]);
    const e = new PracticeEngine(song, {
      handFilter: HandFilter.RightOnly,
      countInBeats: 0,
    });
    const acc = e.accompanimentNotes.map((n) => n.midi).sort((a, b) => a - b);
    assert.deepEqual(acc, [48, 50], "la izquierda la toca la app");
  });

  test("un evento que solo tiene notas de la otra mano no cuelga la espera", () => {
    // El evento del medio es solo de la izquierda. Practicando la derecha, el
    // motor no debe quedarse esperando una nota que nunca se va a pedir.
    const song = makeSong([[1.0, 72], [1.5, 48], [2.0, 74]]);
    const e = new PracticeEngine(song, {
      mode: PracticeMode.Wait,
      handFilter: HandFilter.RightOnly,
      countInBeats: 0,
    });
    e.tick(0);
    e.tick(1.0);
    e.noteOn(played(72, 1.0));
    const s = e.tick(2.0);
    assert.deepEqual(s.pendingMidis, [74], "deberia haber saltado al siguiente de la derecha");
  });
});

describe("niveles de arreglo", () => {
  test("en facil se esperan menos notas que en original", () => {
    const song = makeSong([[1.0, 60, 64, 67]]);
    // Marcamos el Mi y el Sol como solo-original.
    song.notes[1]!.minDifficulty = Difficulty.Original;
    song.notes[2]!.minDifficulty = Difficulty.Intermediate;

    const facil = new PracticeEngine(song, {
      mode: PracticeMode.Wait,
      difficulty: Difficulty.Easy,
      countInBeats: 0,
    });
    facil.tick(0);
    facil.tick(1.0);
    assert.deepEqual(facil.state.pendingMidis, [60]);

    const original = new PracticeEngine(song, {
      mode: PracticeMode.Wait,
      difficulty: Difficulty.Original,
      countInBeats: 0,
    });
    original.tick(0);
    original.tick(1.0);
    assert.equal(original.state.pendingMidis.length, 3);
  });
});

describe("cuenta atras y final", () => {
  test("la cuenta atras arranca el cursor en negativo", () => {
    const song = makeSong([[0, 60]], 120); // negra = 0.5 s
    const e = new PracticeEngine(song, { countInBeats: 4, mode: PracticeMode.Wait });
    const s = e.tick(0);
    assert.ok(Math.abs(s.songTimeSec + 2.0) < 1e-9, `esperaba -2.0, obtuve ${s.songTimeSec}`);
  });

  test("la sesion termina cuando se completan todos los eventos", () => {
    const song = makeSong([[0.5, 60], [1.0, 62]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Wait, countInBeats: 0 });
    e.tick(0);
    e.tick(0.5);
    e.noteOn(played(60, 0.5));
    e.tick(1.0);
    const s = e.noteOn(played(62, 1.0));
    assert.ok(s.finished);
    assert.equal(s.stats.eventsCompleted, 2);
  });

  test("el modo escucha no pide nada", () => {
    const song = makeSong([[1.0, 60], [2.0, 62]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Listen, countInBeats: 0 });
    e.tick(0);
    const s = e.tick(5);
    assert.ok(!s.isWaiting);
    assert.ok(s.songTimeSec >= 4.9);
    assert.equal(s.stats.notesHit, 0);
    assert.equal(s.stats.notesMissed, 0);
  });
});

describe("estadisticas", () => {
  test("la desviacion media conserva el signo: negativa si el usuario se adelanta", () => {
    const song = makeSong([[1.0, 60], [2.0, 62]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Follow, countInBeats: 0 });
    e.tick(0);
    e.tick(1.0);
    e.noteOn(played(60, 0.95));  // 50 ms antes
    e.tick(2.0);
    const s = e.noteOn(played(62, 1.96)); // 40 ms antes
    assert.ok(s.stats.meanDeltaMs < 0, `esperaba negativa, obtuve ${s.stats.meanDeltaMs}`);
    assert.ok(Math.abs(s.stats.meanDeltaMs - -45) < 1, `esperaba ~-45 ms`);
  });
});

describe("el tiempo solo se mide donde significa algo", () => {
  test("en modo espera no se mide el tiempo", () => {
    // El cursor esta detenido esperando *a esta nota*, asi que la desviacion que
    // se mediria no es un retraso ritmico sino lo que el alumno tarda en pensar.
    // Contarla llenaria el marcador de "te retrasas tres segundos" justo en el
    // modo que existe para quitar la prisa.
    const song = makeSong([[1.0, 60, 64], [2.0, 62]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Wait, countInBeats: 0 });
    e.tick(0);
    let s = e.tick(1.2);
    assert.equal(s.isWaiting, true);

    // El alumno se toma cinco segundos largos en encontrar las teclas.
    s = e.tick(6.0);
    for (const midi of [...s.pendingMidis]) s = e.noteOn(played(midi, 6.0));

    assert.equal(s.stats.notesHit, 2);
    assert.equal(s.stats.meanDeltaMs, 0, "la desviacion no debe acumularse");
    assert.equal(s.stats.grades.perfect, 2, "el acierto se anota como perfecto");
    assert.equal(s.stats.grades.late, 0);
  });

  test("en modo seguimiento si se mide el tiempo", () => {
    // El contrapeso: en seguimiento el cursor no espera, asi que la desviacion
    // si dice algo del ritmo y tiene que acumularse.
    const song = makeSong([[1.0, 60], [2.0, 62]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Follow, countInBeats: 0 });
    e.tick(0);
    e.tick(1.0);
    const s = e.noteOn(played(60, 1.08));

    assert.equal(s.stats.notesHit, 1);
    assert.ok(s.stats.meanDeltaMs > 0, "debe registrar que llego tarde");
  });
});

describe("repeticiones de una seccion", () => {
  /**
   * Toca la pieza entera una vez y deja que el motor cierre la pasada.
   *
   * Las notas se sellan con el reloj de *cancion* que el propio motor dice,
   * no con el de la sesion: a partir de la segunda vuelta los dos relojes ya
   * no coinciden -- la sesion sigue corriendo y la cancion vuelve al
   * principio -- y una nota sellada con el de la sesion llega siempre tarde.
   */
  function pasada(e: PracticeEngine, desde: number): number {
    let t = desde;
    for (let n = 0; n < 2; n += 1) {
      let s = e.tick(t);
      while (!s.isWaiting && t < desde + 20) {
        t += 0.1;
        s = e.tick(t);
      }
      e.noteOn(played(s.pendingMidis[0]!, s.songTimeSec));
      t += 0.1;
    }
    t += 2;
    e.tick(t);
    return t;
  }

  test("una sola pasada termina la sesion, como antes", () => {
    const song = makeSong([[0.5, 60], [1.0, 62]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Wait, countInBeats: 0 });
    e.tick(0);
    e.tick(0.5);
    e.noteOn(played(60, 0.5));
    e.tick(1.0);
    const s = e.noteOn(played(62, 1.0));
    assert.equal(s.repetitionsDone, 1);
    assert.ok(s.finished);
  });

  test("con tres repeticiones no termina hasta la tercera", () => {
    const song = makeSong([[0.5, 60], [1.0, 62]]);
    const e = new PracticeEngine(song, {
      mode: PracticeMode.Wait,
      countInBeats: 0,
      repetitions: 3,
    });
    let t = 0;
    const vistas: Array<[number, boolean]> = [];
    for (let i = 0; i < 3; i += 1) {
      t = pasada(e, t);
      const s = e.tick(t);
      vistas.push([s.repetitionsDone, s.finished]);
    }
    assert.deepEqual(vistas, [
      [1, false],
      [2, false],
      [3, true],
    ]);
  });

  test("la cuenta no sube sola mientras el motor sigue corriendo al final", () => {
    // La condicion de final sigue siendo cierta en cada tick posterior. Sin
    // cuidado, una seccion terminada sumaria una repeticion por fotograma.
    const song = makeSong([[0.5, 60], [1.0, 62]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Wait, countInBeats: 0 });
    let t = pasada(e, 0);
    for (let i = 0; i < 20; i += 1) {
      t += 0.5;
      e.tick(t);
    }
    assert.equal(e.tick(t).repetitionsDone, 1);
  });

  test("cada repeticion empieza con el piano roll limpio", () => {
    // Los veredictos son de la pasada en curso. Si no se borran, la segunda
    // vuelta arranca con todas las notas ya pintadas de acierto y no se ve lo
    // que se acaba de tocar.
    const song = makeSong([[0.5, 60], [1.0, 62]]);
    const e = new PracticeEngine(song, {
      mode: PracticeMode.Wait,
      countInBeats: 0,
      repetitions: 2,
    });
    e.tick(0);
    let s = e.tick(0.5);
    s = e.noteOn(played(60, s.songTimeSec));
    assert.equal(s.judgements.size, 1, "la nota tocada queda marcada");
    s = e.tick(1.0);
    s = e.noteOn(played(62, s.songTimeSec));
    assert.equal(s.judgements.size, 2, "las dos notas de la pasada estan marcadas");

    // El reloj pasa del final: se cierra la pasada y empieza la siguiente.
    const fin = e.tick(3.5);
    assert.equal(fin.repetitionsDone, 1);
    assert.equal(fin.judgements.size, 0, "la segunda pasada empieza sin veredictos");
  });

  test("la puntuacion, en cambio, se acumula entre repeticiones", () => {
    const song = makeSong([[0.5, 60], [1.0, 62]]);
    const e = new PracticeEngine(song, {
      mode: PracticeMode.Wait,
      countInBeats: 0,
      repetitions: 2,
    });
    let t = pasada(e, 0);
    t = pasada(e, t);
    assert.equal(e.tick(t).stats.notesHit, 4, "dos notas por pasada, dos pasadas");
  });

  test("el bucle vuelve a contar desde cero al completar la tanda", () => {
    const song = makeSong([[0.5, 60], [1.0, 62]]);
    const e = new PracticeEngine(song, {
      mode: PracticeMode.Wait,
      countInBeats: 0,
      repetitions: 2,
      loop: true,
    });
    let t = pasada(e, 0);
    t = pasada(e, t);
    const s = e.tick(t);
    assert.equal(s.repetitionsDone, 0, "la tanda vuelve a empezar");
    assert.ok(!s.finished, "en bucle no se termina nunca");
  });
});

describe("cambiar de opcion sin crear otro motor", () => {
  /** Dos secciones de dos notas cada una, en 4/4 a 120 bpm (negra = 0,5 s). */
  function dosPartes(): Song {
    const song = makeSong([[0.5, 60], [1.0, 62], [2.5, 64], [3.0, 65]]);
    return {
      ...song,
      sections: [
        { ...song.sections[0]!, index: 0, label: "A", startSec: 0, endSec: 2, endBeat: 4 },
        {
          ...song.sections[0]!,
          index: 1,
          label: "B",
          startSec: 2,
          endSec: 4,
          startBeat: 4,
          endBeat: 8,
        },
      ],
    };
  }

  test("elegir otra parte cambia las notas que se esperan, no solo la etiqueta", () => {
    // Antes esto fallaba en silencio: la lista de eventos se calculaba una
    // vez en el constructor, asi que la pantalla cambiaba de parte y el motor
    // seguia pidiendo las notas de la anterior.
    const e = new PracticeEngine(dosPartes(), {
      mode: PracticeMode.Wait,
      countInBeats: 0,
      sectionIndex: 0,
    });
    e.tick(0);
    assert.deepEqual(e.tick(0.5).pendingMidis, [60], "la parte A empieza en 60");

    e.setOptions({ sectionIndex: 1 });
    const s = e.tick(0.6);
    assert.deepEqual(s.pendingMidis, [64], "la parte B empieza en 64");
    assert.ok(Math.abs(s.songTimeSec - 2) < 0.2, `el reloj salta a la parte B: ${s.songTimeSec}`);
  });

  test("cambiar de parte pone las vueltas y la puntuacion a cero", () => {
    const e = new PracticeEngine(dosPartes(), {
      mode: PracticeMode.Wait,
      countInBeats: 0,
      sectionIndex: 0,
    });
    e.tick(0);
    e.tick(0.5);
    e.noteOn(played(60, 0.5));
    e.tick(1.0);
    const antes = e.noteOn(played(62, 1.0));
    assert.equal(antes.repetitionsDone, 1);
    assert.equal(antes.stats.notesHit, 2);

    e.setOptions({ sectionIndex: 1 });
    const s = e.tick(1.1);
    assert.equal(s.repetitionsDone, 0, "la parte nueva no viene aprendida");
    assert.equal(s.stats.notesHit, 0, "la puntuacion era de la parte anterior");
    assert.equal(s.stats.notesExpected, 2, "el total es el de la parte nueva");
    assert.equal(s.judgements.size, 0);
  });

  test("cambiar de mano en caliente cambia lo que se pide y conserva el sitio", () => {
    const song = makeSong([[0.5, 48, 72], [1.0, 50, 74]]);
    const e = new PracticeEngine(song, { mode: PracticeMode.Wait, countInBeats: 0 });
    e.tick(0);
    assert.deepEqual(e.tick(0.5).pendingMidis.sort(), [48, 72], "las dos manos");

    e.setOptions({ handFilter: HandFilter.RightOnly });
    const s = e.tick(0.5);
    assert.deepEqual(s.pendingMidis, [72], "solo la derecha");
    assert.ok(Math.abs(s.songTimeSec - 0.5) < 1e-9, "el reloj no se mueve");
  });

  test("las opciones que no cambian la lista no rehacen nada", () => {
    const e = new PracticeEngine(dosPartes(), {
      mode: PracticeMode.Wait,
      countInBeats: 0,
      sectionIndex: 0,
    });
    e.tick(0);
    e.tick(0.5);
    e.noteOn(played(60, 0.5));
    const antes = e.tick(0.5);
    e.setOptions({ speed: 0.5, loop: true, mode: PracticeMode.Follow });
    const s = e.tick(0.5);
    assert.equal(s.stats.notesHit, antes.stats.notesHit, "no se pierde la puntuacion");
    assert.equal(s.judgements.size, antes.judgements.size, "ni los veredictos");
  });

  test("volver a poner la misma seccion no reinicia nada", () => {
    const e = new PracticeEngine(dosPartes(), {
      mode: PracticeMode.Wait,
      countInBeats: 0,
      sectionIndex: 0,
    });
    e.tick(0);
    e.tick(0.5);
    e.noteOn(played(60, 0.5));
    e.setOptions({ sectionIndex: 0 });
    assert.equal(e.tick(0.5).stats.notesHit, 1);
  });
});
