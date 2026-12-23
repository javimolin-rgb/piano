import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { adaptiveSplitPoint, groupByOnset, separateHands } from "../dist/hands.js";
import { Hand } from "../dist/types.js";

/** Atajo para construir notas: [midi, inicio, duracion]. */
function n(midi: number, onsetSec: number, dur = 0.5) {
  return { midi, onsetSec, offsetSec: onsetSec + dur };
}

describe("agrupado por ataque", () => {
  test("notas simultaneas forman un unico evento, ordenado de grave a agudo", () => {
    const notes = [n(67, 0.0), n(60, 0.01), n(64, 0.02)];
    const events = groupByOnset(notes, 0.05);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0]!.pitches, [60, 64, 67]);
  });

  test("ataques separados forman eventos distintos", () => {
    const events = groupByOnset([n(60, 0), n(62, 0.5), n(64, 1)], 0.05);
    assert.equal(events.length, 3);
  });

  test("un arpegio rapido no se funde en un solo acorde", () => {
    // Cuatro notas cada 40 ms con ventana de 50 ms. Si el agrupado encadenara
    // desde la ultima nota, las cuatro acabarian en el mismo evento pese a
    // abarcar 120 ms. Anclando en la primera, se parten.
    const notes = [n(60, 0), n(64, 0.04), n(67, 0.08), n(72, 0.12)];
    const events = groupByOnset(notes, 0.05);
    assert.ok(events.length > 1, `esperaba varios eventos, obtuve ${events.length}`);
  });
});

describe("punto de corte adaptativo", () => {
  test("una pieza centrada en Do4 corta cerca de Do4", () => {
    const notes = [n(48, 0), n(52, 0.5), n(60, 1), n(64, 1.5), n(72, 2)];
    const split = adaptiveSplitPoint(notes);
    assert.ok(split >= 52 && split <= 64, `corte en ${split}`);
  });

  test("una pieza entera en el agudo no manda todo a una mano", () => {
    // Si el corte fuera el Do4 fijo, estas notas (todas por encima) irian todas
    // a la derecha. El corte adaptativo tiene que subir con la pieza.
    const notes = [n(72, 0), n(76, 0.5), n(79, 1), n(84, 1.5), n(88, 2)];
    const split = adaptiveSplitPoint(notes);
    assert.ok(split > 70, `el corte deberia subir con la tesitura, esta en ${split}`);
  });

  test("las notas largas pesan mas que los adornos rapidos", () => {
    // Un bajo largo y muchos adornos cortos agudos: la mediana ponderada por
    // duracion tira hacia el bajo.
    const notes = [
      n(40, 0, 4),
      ...Array.from({ length: 8 }, (_, i) => n(80 + i, i * 0.05, 0.05)),
    ];
    const split = adaptiveSplitPoint(notes);
    assert.ok(split < 80, `esperaba un corte bajo, obtuve ${split}`);
  });

  test("sin notas devuelve el Do central", () => {
    assert.equal(adaptiveSplitPoint([]), 60);
  });
});

describe("separacion de manos", () => {
  test("acompanamiento grave y melodia aguda se separan limpiamente", () => {
    const notes = [
      n(48, 0.0), n(55, 0.0), // bajo + quinta
      n(72, 0.0),             // melodia
      n(48, 1.0), n(55, 1.0),
      n(74, 1.0),
      n(48, 2.0), n(55, 2.0),
      n(76, 2.0),
    ];
    const hands = separateHands(notes);
    for (let i = 0; i < notes.length; i++) {
      const expected = notes[i]!.midi >= 72 ? Hand.Right : Hand.Left;
      assert.equal(hands[i], expected, `nota ${notes[i]!.midi} -> ${hands[i]}`);
    }
  });

  test("un acorde ancho se reparte entre las dos manos en vez de romper la mano", () => {
    // Do2-Sol2-Mi4-Sol4: 31 semitonos. Ninguna mano lo abarca.
    const notes = [n(36, 0), n(43, 0), n(64, 0), n(67, 0)];
    const hands = separateHands(notes);
    assert.equal(hands[0], Hand.Left);
    assert.equal(hands[1], Hand.Left);
    assert.equal(hands[2], Hand.Right);
    assert.equal(hands[3], Hand.Right);
  });

  test("ninguna mano recibe un acorde que no puede abarcar", () => {
    const notes = [n(36, 0), n(43, 0), n(48, 0), n(64, 0), n(67, 0), n(72, 0)];
    const hands = separateHands(notes);
    for (const hand of [Hand.Left, Hand.Right]) {
      const pitches = notes.filter((_, i) => hands[i] === hand).map((x) => x.midi);
      if (pitches.length > 1) {
        const span = Math.max(...pitches) - Math.min(...pitches);
        assert.ok(span <= 16, `${hand} abarca ${span} semitonos: ${pitches.join(",")}`);
      }
    }
  });

  test("una melodia sola se queda en una mano y no salta", () => {
    const notes = [60, 62, 64, 65, 67, 65, 64, 62, 60].map((m, i) => n(m, i * 0.25));
    const hands = separateHands(notes);
    const distinct = new Set(hands);
    assert.equal(distinct.size, 1, `la melodia se reparte en ${distinct.size} manos`);
  });

  test("una pieza entera en el agudo usa las dos manos", () => {
    // Alberti agudo: bajo relativo en 72 y melodia en 88. Un umbral fijo en Do4
    // mandaria las nueve notas a la derecha.
    const notes = [
      n(72, 0.0), n(76, 0.25), n(79, 0.5), n(76, 0.75),
      n(72, 1.0), n(76, 1.25), n(79, 1.5), n(76, 1.75),
    ].concat([n(88, 0.0, 1.0), n(86, 1.0, 1.0)]);
    const hands = separateHands(notes);
    assert.ok(new Set(hands).size === 2, "deberia usar las dos manos");
    // Las dos notas largas agudas son la melodia: mano derecha.
    assert.equal(hands[8], Hand.Right);
    assert.equal(hands[9], Hand.Right);
  });

  test("el optimo es global: el final de la frase cambia el reparto del principio", () => {
    // Una sola nota en el registro medio es ambigua vista en aislamiento. Lo que
    // la desambigua es lo que viene despues. Aqui, el Do4 inicial pertenece a la
    // linea grave, y eso solo se sabe al ver los cuatro graves siguientes.
    const notes = [n(60, 0.0), n(55, 0.2), n(52, 0.4), n(48, 0.6), n(45, 0.8)];
    const hands = separateHands(notes);
    assert.equal(new Set(hands).size, 1, "una escala descendente es una sola mano");
  });

  test("casos degenerados", () => {
    assert.deepEqual(separateHands([]), []);
    assert.deepEqual(separateHands([n(60, 0)]), [Hand.Right]);
  });

  test("la funcion es pura: dos llamadas dan el mismo resultado", () => {
    const notes = [n(48, 0), n(60, 0), n(72, 0), n(50, 1), n(62, 1), n(74, 1)];
    const a = separateHands(notes);
    const b = separateHands(notes);
    assert.deepEqual(a, b, "el enrejado no debe filtrarse entre llamadas");
  });

  test("devuelve una mano por nota, siempre", () => {
    const notes = Array.from({ length: 50 }, (_, i) => n(40 + (i % 40), i * 0.1));
    const hands = separateHands(notes);
    assert.equal(hands.length, notes.length);
    assert.ok(hands.every((h) => h === Hand.Left || h === Hand.Right));
  });
});

describe("piezas que son de una sola mano", () => {
  test("una melodia en el agudo va entera a la derecha", () => {
    // El corte adaptativo es la mediana de alturas de la propia pieza, y eso
    // presupone que hay dos manos que repartir. Antes, esta melodia de Sol4 a
    // Re5 se partia por su propia mediana: cuatro notas a cada mano, saltando
    // de una a otra nota a nota. Una melodia no se toca asi.
    const notes = [67, 69, 71, 72, 74, 72, 71, 69].map((m, i) => n(m, i * 0.3, 0.28));
    const hands = separateHands(notes);
    assert.deepEqual([...new Set(hands)], [Hand.Right]);
  });

  test("una melodia en el grave va entera a la izquierda", () => {
    const notes = [48, 50, 52, 53, 55, 53, 52, 50].map((m, i) => n(m, i * 0.3, 0.28));
    const hands = separateHands(notes);
    assert.deepEqual([...new Set(hands)], [Hand.Left]);
  });

  test("una melodia que recorre tres octavas sigue siendo de una mano", () => {
    // El ambito de la pieza no decide nada: una mano recorre el teclado
    // entero desplazandose. Lo que exige dos manos es lo que suena **a la vez**.
    const notes = [60, 67, 72, 79, 84, 79, 72, 67].map((m, i) => n(m, i * 0.3, 0.28));
    assert.equal(new Set(separateHands(notes)).size, 1);
  });

  test("dos notas a una octava sonando juntas son dos manos", () => {
    const notes = [60, 72].map((m) => n(m, 0, 1.0));
    assert.equal(new Set(separateHands(notes)).size, 2);
  });

  test("un acorde que cabe en una mano se queda en una mano", () => {
    const notes = [60, 64, 67].map((m) => n(m, 0, 1.0));
    assert.equal(new Set(separateHands(notes)).size, 1);
  });
});

describe("el alcance comodo de una mano", () => {
  test("octavas paralelas se reparten una linea por mano", () => {
    // Con el alcance comodo en una octava, `spanCost` cobraba **cero** por una
    // mano que abarcase la octava entera, asi que al solucionador le salia
    // gratis dar las dos notas a la derecha y ahorrarse el movimiento de la
    // izquierda: la mano izquierda se desentendia a mitad de la pieza.
    const notes = [60, 62, 64, 65].flatMap((m, i) => [n(m, i * 0.5, 0.45), n(m + 12, i * 0.5, 0.45)]);
    const hands = separateHands(notes);
    for (let i = 0; i < notes.length; i++) {
      const esperada = notes[i]!.midi >= 72 ? Hand.Right : Hand.Left;
      assert.equal(hands[i], esperada, `MIDI ${notes[i]!.midi} fue a ${hands[i]}`);
    }
  });
});
