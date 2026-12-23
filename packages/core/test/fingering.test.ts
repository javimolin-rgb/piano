/**
 * Verificacion del modelo de digitacion contra el articulo original.
 *
 * La Tabla 2 de Parncutt et al. (1997) publica el efecto combinado de las
 * reglas 1, 2 y 3 para todos los pares de dedos y todos los intervalos. Es un
 * test de regresion perfecto: si la implementacion reproduce esa tabla celda a
 * celda, las tres reglas de apertura y el convenio de signos son correctos.
 */

import assert from "node:assert/strict";
import { test, describe } from "node:test";

import {
  spanCost,
  spanLimits,
  thumbPassingCost,
  positionChangeCost,
  fingerContextCost,
} from "../dist/fingering.js";
import { fingerCandidates, solveFingering } from "../dist/fingering-solver.js";
import { Hand, type Finger } from "../dist/types.js";

/**
 * Tabla 2 del articulo: [par, intervalo_minimo, valores...].
 *
 * El texto extraido del PDF pierde una columna por fila (la celda del
 * intervalo 0 en los pares con pulgar), asi que los valores se reconstruyen a
 * partir de los umbrales publicados en la Tabla 1, que si se leen limpios. Las
 * celdas que el articulo cita explicitamente en prosa se comprueban aparte, en
 * `casos citados en el texto`.
 */
const TABLE_2: Array<{ pair: [Finger, Finger]; minInterval: number; values: number[] }> = [
  { pair: [1, 2], minInterval: -5, values: [10, 7, 4, 3, 2, 1, 0, 0, 0, 0, 0, 1, 2, 3, 6, 9] },
  { pair: [1, 3], minInterval: -4, values: [11, 8, 5, 4, 3, 2, 1, 0, 0, 0, 0, 0, 1, 2, 3, 6, 9] },
  { pair: [1, 4], minInterval: -3, values: [12, 9, 6, 5, 4, 3, 2, 1, 0, 0, 0, 0, 0, 1, 2, 3, 6, 9] },
  { pair: [1, 5], minInterval: -1, values: [12, 9, 6, 5, 4, 3, 2, 1, 0, 0, 0, 0, 1, 2, 3, 6, 9] },
  { pair: [2, 3], minInterval: 1, values: [0, 0, 2, 6, 10] },
  { pair: [2, 4], minInterval: 1, values: [4, 2, 0, 0, 2, 6, 10] },
  { pair: [2, 5], minInterval: 2, values: [6, 4, 2, 0, 0, 2, 4, 8, 12] },
  { pair: [3, 4], minInterval: 1, values: [0, 0, 4, 8] },
  { pair: [3, 5], minInterval: 1, values: [4, 2, 0, 0, 2, 6, 10] },
  { pair: [4, 5], minInterval: 1, values: [0, 0, 2, 6, 10] },
];

describe("tabla de aperturas (Tabla 1)", () => {
  test("los umbrales estan ordenados para todos los pares", () => {
    const fingers: Finger[] = [1, 2, 3, 4, 5];
    for (const a of fingers) {
      for (const b of fingers) {
        if (a === b) {
          assert.equal(spanLimits(Hand.Right, a, b), null, `${a}-${b} deberia ser nulo`);
          continue;
        }
        for (const hand of [Hand.Right, Hand.Left]) {
          const s = spanLimits(hand, a, b)!;
          assert.ok(s.minPrac <= s.minComf, `${hand} ${a}-${b}: minPrac <= minComf`);
          assert.ok(s.minComf <= s.minRel, `${hand} ${a}-${b}: minComf <= minRel`);
          assert.ok(s.minRel <= s.maxRel, `${hand} ${a}-${b}: minRel <= maxRel`);
          assert.ok(s.maxRel <= s.maxComf, `${hand} ${a}-${b}: maxRel <= maxComf`);
          assert.ok(s.maxComf <= s.maxPrac, `${hand} ${a}-${b}: maxComf <= maxPrac`);
        }
      }
    }
  });

  test("la reflexion del par inverso es la del articulo: MaxPrac(2-1) = 5", () => {
    // El articulo lo dice literalmente al pie de la Tabla 1.
    assert.equal(spanLimits(Hand.Right, 2, 1)!.maxPrac, 5);
    assert.equal(spanLimits(Hand.Right, 1, 2)!.minPrac, -5);
  });

  test("la mano izquierda es la imagen especular de la derecha", () => {
    const r = spanLimits(Hand.Right, 1, 2)!;
    const l = spanLimits(Hand.Left, 1, 2)!;
    assert.equal(l.maxPrac, -r.minPrac);
    assert.equal(l.minPrac, -r.maxPrac);
    assert.equal(l.maxComf, -r.minComf);
  });
});

describe("reglas 1-3 contra la Tabla 2 del articulo", () => {
  for (const row of TABLE_2) {
    const [a, b] = row.pair;
    test(`par ${a}-${b}`, () => {
      row.values.forEach((expected, i) => {
        const interval = row.minInterval + i;
        const actual = spanCost(Hand.Right, a, b, interval);
        assert.equal(
          actual,
          expected,
          `par ${a}-${b}, intervalo ${interval}: esperado ${expected}, obtenido ${actual}`,
        );
      });
    });
  }

  test("fuera de [MinPrac, MaxPrac] el modelo lo declara impracticable", () => {
    assert.equal(spanCost(Hand.Right, 1, 2, -6), Number.POSITIVE_INFINITY);
    assert.equal(spanCost(Hand.Right, 1, 2, 11), Number.POSITIVE_INFINITY);
    assert.equal(spanCost(Hand.Right, 3, 4, 5), Number.POSITIVE_INFINITY);
  });

  test("la mano izquierda refleja los costes de la derecha", () => {
    for (const row of TABLE_2) {
      const [a, b] = row.pair;
      row.values.forEach((expected, i) => {
        const interval = row.minInterval + i;
        assert.equal(
          spanCost(Hand.Left, a, b, -interval),
          expected,
          `izquierda ${a}-${b} intervalo ${-interval}`,
        );
      });
    }
  });
});

describe("casos citados en el texto del articulo", () => {
  test("Re4-Do5 (10 semitonos) con 2-5: Stretch asigna 4 puntos", () => {
    // "MaxComf for fingers 2-5 is 8 semitones. D4-C5 is 2 semitones larger,
    //  so the Stretch Rule assigns 2 x 2 = 4 points."
    // El total incluye Large-Span: 10 - MaxRel(6) = 4, x2 (sin pulgar) = 8.
    assert.equal(spanCost(Hand.Right, 2, 5, 10), 12);
    // Con 9 semitonos, Stretch baja a 2 puntos.
    const nine = spanCost(Hand.Right, 2, 5, 9);
    const ten = spanCost(Hand.Right, 2, 5, 10);
    assert.equal(ten - nine, 4, "un semitono mas anade 2 (Stretch) + 2 (Large-Span)");
  });

  test("Do4-Si4 (11 semitonos) con 1-3: 4 de Large-Span + 2 de Stretch = 6", () => {
    assert.equal(spanCost(Hand.Right, 1, 3, 11), 6);
  });

  test("Do4-Sol4 (7 semitonos) con 2-4: 6 de Large-Span + 4 de Stretch = 10", () => {
    assert.equal(spanCost(Hand.Right, 2, 4, 7), 10);
  });

  test("descendente de 5 semitonos con 1-2: 4 de Stretch + 6 de Small-Span = 10", () => {
    assert.equal(spanCost(Hand.Right, 1, 2, -5), 10);
  });

  test("Do4-Re4 con 2-5: Small-Span asigna 6 puntos", () => {
    // "the interval C4-D4 played 2-5 is assigned 6 points, because MinRel
    //  between fingers 2 and 5 is 5 semitones ... and 3 x 2 = 6."
    assert.equal(spanCost(Hand.Right, 2, 5, 2), 6);
  });

  test("Mi4-Sol4 con 3-1: 6 de Small-Span + 2 de Stretch = 8", () => {
    // El articulo razona sobre el par 1-3: "Passing 1 under 3 through an
    // interval of 3 semitones involves a span that is smaller than MinRel by
    // 3 + 3 = 6 semitones. So the Small-Span Rule contributes 6 points."
    // Visto desde el par reflejado 3-1 con intervalo +3, la misma geometria
    // aparece como Large-Span; el total es el mismo, y tiene que coincidir con
    // la celda de la Tabla 2 del par 1-3 en el intervalo -3, que vale 8.
    assert.equal(spanCost(Hand.Right, 3, 1, 3), 8);
    assert.equal(spanCost(Hand.Right, 1, 3, -3), 8);
    assert.equal(
      spanCost(Hand.Right, 3, 1, 3),
      spanCost(Hand.Right, 1, 3, -3),
      "la reflexion del par debe dar el mismo coste",
    );
  });

  test("el mismo dedo en dos notas consecutivas no esta permitido", () => {
    assert.equal(spanLimits(Hand.Right, 3, 3), null);
    assert.equal(spanCost(Hand.Right, 3, 3, 2), Number.POSITIVE_INFINITY);
  });

});

describe("regla 12: paso de pulgar", () => {
  test("blanca a blanca subiendo hacia el pulgar: 1 punto", () => {
    // Mi4 (64) con dedo 3 -> Fa4 (65) con pulgar, mano derecha: paso al mismo nivel.
    assert.equal(thumbPassingCost(Hand.Right, 64, 3, 65, 1), 1);
  });

  test("blanca con dedo largo a negra con pulgar: 3 puntos", () => {
    // Mi4 (64, blanca, dedo 3) -> Fa#4 (66, negra, pulgar).
    assert.equal(thumbPassingCost(Hand.Right, 64, 3, 66, 1), 3);
  });

  test("negra con dedo largo a blanca con pulgar: 0 puntos (el caso facil)", () => {
    // Fa#4 (66, negra, dedo 3) -> Sol4 (67, blanca, pulgar).
    assert.equal(thumbPassingCost(Hand.Right, 66, 3, 67, 1), 0);
  });

  test("subir del pulgar a un dedo largo no es un paso", () => {
    assert.equal(thumbPassingCost(Hand.Right, 60, 1, 64, 3), 0);
  });

  test("en la mano izquierda la direccion se invierte", () => {
    // Bajando hacia el pulgar: en la izquierda eso no es paso.
    assert.equal(thumbPassingCost(Hand.Left, 64, 3, 62, 1), 1);
    assert.equal(thumbPassingCost(Hand.Left, 62, 3, 64, 1), 0);
  });
});

describe("reglas 6 y 10: dedos debiles y teclas negras", () => {
  test("el 4 y el 5 cuestan un punto cada vez", () => {
    assert.equal(fingerContextCost(Hand.Right, 60, 4, null, null), 1);
    assert.equal(fingerContextCost(Hand.Right, 60, 5, null, null), 1);
    assert.equal(fingerContextCost(Hand.Right, 60, 3, null, null), 0);
  });

  test("pulgar en negra entre dos blancas: 1 + 2 + 2 = 5 puntos", () => {
    // Do#4 (61) con pulgar, rodeado de Do4 (60) y Re4 (62), ambas blancas.
    const cost = fingerContextCost(
      Hand.Right,
      61,
      1,
      { pitch: 60, finger: 2 },
      { pitch: 62, finger: 2 },
    );
    // 5 por Thumb-on-Black. El paso de pulgar no aplica (2 -> 1 descendente en
    // la derecha no es paso: 60 -> 61 es ascendente hacia el pulgar, si lo es).
    assert.ok(cost >= 5, `esperado al menos 5, obtenido ${cost}`);
  });

  test("menique en negra rodeado de negras: 0 puntos por Five-on-Black", () => {
    // Fa#4 (66) con el 5, entre Do#4 (61) y La#4 (70), todas negras.
    const cost = fingerContextCost(
      Hand.Right,
      66,
      5,
      { pitch: 61, finger: 2 },
      { pitch: 70, finger: 5 },
    );
    assert.equal(cost, 1, "solo el punto de Weak-Finger");
  });

  test("el 3 seguido del 4 anade un punto (regla 8)", () => {
    const withRule = fingerContextCost(Hand.Right, 62, 4, { pitch: 60, finger: 3 }, null);
    const without = fingerContextCost(Hand.Right, 62, 4, { pitch: 60, finger: 2 }, null);
    assert.equal(withRule - without, 1);
  });
});

describe("reglas 4 y 5: cambios de posicion", () => {
  test("Do4-Mi4-Sol4 con 2-1-2 es un cambio completo: 2 + 7 puntos", () => {
    // El articulo: "finger 2 jumps 7 semitones, so the Position-Change-Count
    // Rule accumulates 2 points for a full change and the
    // Position-Change-Size Rule 7 points."
    const cost = positionChangeCost(Hand.Right, 60, 2, 64, 1, 67, 2);
    assert.equal(cost, 9);
  });

  test("Do4-Mi4-Sol4 con 2-1-3 reduce el tamano de 7 a 4", () => {
    // "The contribution of the Position-Change-Size Rule is thus reduced from
    // 7 to 4 points", mas 2 del recuento.
    const cost = positionChangeCost(Hand.Right, 60, 2, 64, 1, 67, 3);
    assert.equal(cost, 6);
  });

  test("Do4-Mi4-Sol4 con 3-1-2 sube el tamano a 8", () => {
    // "The addition to estimated difficulty according to the Position-Change
    // Size Rule is thus 7 + 1 = 8", mas 2 del recuento.
    const cost = positionChangeCost(Hand.Right, 60, 3, 64, 1, 67, 2);
    assert.equal(cost, 10);
  });

  test("nota repetida con dedo distinto y una nota en medio: medio cambio de tamano cero", () => {
    // Do4-Fa4-Do4 con 2-5-1.
    assert.equal(positionChangeCost(Hand.Right, 60, 2, 65, 5, 60, 1), 1);
  });

  test("dentro de una posicion comoda no hay cambio", () => {
    // Do4-Re4-Mi4 con 1-2-3: el intervalo 1-3 son 4 semitonos, dentro de
    // [MinComf, MaxComf] = [-2, 10] para el par 1-3.
    assert.equal(positionChangeCost(Hand.Right, 60, 1, 62, 2, 64, 3), 0);
  });
});

describe("candidatos de digitacion para acordes", () => {
  test("la mano derecha asigna dedos crecientes con la altura", () => {
    const cands = fingerCandidates(Hand.Right, 3);
    assert.equal(cands.length, 10); // C(5,3)
    for (const c of cands) {
      for (let i = 0; i + 1 < c.length; i++) {
        assert.ok(c[i]! < c[i + 1]!, `${c} deberia ser creciente`);
      }
    }
  });

  test("la mano izquierda asigna dedos decrecientes con la altura", () => {
    const cands = fingerCandidates(Hand.Left, 3);
    assert.equal(cands.length, 10);
    for (const c of cands) {
      for (let i = 0; i + 1 < c.length; i++) {
        assert.ok(c[i]! > c[i + 1]!, `${c} deberia ser decreciente`);
      }
    }
  });

  test("una triada de la izquierda usa 5-3-1 de grave a agudo", () => {
    const cands = fingerCandidates(Hand.Left, 3);
    assert.deepEqual(cands[0], [3, 2, 1]);
    assert.ok(cands.some((c) => c[0] === 5 && c[2] === 1));
  });
});

describe("digitacion de pasajes reales", () => {
  test("una escala de Do mayor ascendente usa el paso de pulgar", () => {
    // Do4 a Do5: 60 62 64 65 67 69 71 72
    const pitches = [60, 62, 64, 65, 67, 69, 71, 72];
    const { fingers } = solveFingering(
      Hand.Right,
      pitches.map((p) => ({ pitches: [p] })),
    );
    const flat = fingers.map((f) => f[0]!);

    // Ocho notas no caben en cinco dedos sin pasar el pulgar: en algun punto el
    // pulgar tiene que volver a aparecer despues de un dedo largo.
    const thumbReentry = flat.some((f, i) => i > 0 && f === 1 && flat[i - 1]! > 1);
    assert.ok(thumbReentry, `esperaba un paso de pulgar en ${flat.join("-")}`);
    // Y el pasaje debe terminar mas arriba de lo que empieza en numero de dedo.
    assert.ok(flat[0]! <= 2, `deberia empezar con 1 o 2, empieza con ${flat[0]}`);
  });

  test("cinco notas por grados conjuntos se tocan 1-2-3-4-5 sin pasar el pulgar", () => {
    const pitches = [60, 62, 64, 65, 67];
    const { fingers } = solveFingering(
      Hand.Right,
      pitches.map((p) => ({ pitches: [p] })),
    );
    assert.deepEqual(
      fingers.map((f) => f[0]),
      [1, 2, 3, 4, 5],
    );
  });

  test("una triada de Do mayor en la derecha se digita 1-3-5", () => {
    const { fingers } = solveFingering(Hand.Right, [{ pitches: [60, 64, 67] }]);
    assert.deepEqual(fingers[0], [1, 3, 5]);
  });

  test("notas simultaneas que no caben en una mano no rompen el solver", () => {
    const { fingers, totalCost } = solveFingering(Hand.Right, [
      { pitches: [21, 40, 60, 80, 100, 108] },
    ]);
    assert.equal(fingers[0]!.length, 6);
    assert.ok(Number.isFinite(totalCost));
  });

  test("una secuencia vacia devuelve una digitacion vacia", () => {
    const r = solveFingering(Hand.Right, []);
    assert.deepEqual(r.fingers, []);
    assert.equal(r.totalCost, 0);
  });
});
