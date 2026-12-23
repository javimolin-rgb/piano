/**
 * Estimacion de tempo y de tonalidad.
 *
 * Las dos deciden como se **lee** una cancion importada: el tempo fija la
 * rejilla de compases sobre la que se cuantiza y se dibuja el piano roll, y la
 * tonalidad decide como se escribe cada tecla negra -- la misma tecla es Fa# en
 * Sol mayor y Solb en Reb mayor.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { estimateKey, estimateTempo } from "../dist/index.js";

describe("estimacion de tempo", () => {
  function onsets(times: readonly number[]) {
    return times.map((t) => ({
      midi: 60,
      onsetSec: t,
      offsetSec: t + 0.2,
      velocity: 80,
      confidence: 1,
    }));
  }

  test("encuentra el tempo de una figuracion regular", () => {
    // Antes de la ventana de preferencia, estos cuatro daban 51,5 / 50 / 80 /
    // 50: la puntuacion se dividia por el numero de pulsos, y como un tempo
    // lento tiene pocos pulsos, el cociente crecia aunque los ataques cayeran
    // fuera. Se iba al minimo del rango casi siempre, y la rejilla de compases
    // de toda cancion importada salia mal.
    assert.equal(estimateTempo(onsets([0.3, 0.8, 1.3, 1.8, 2.3, 2.8, 3.3, 3.8])).tempoBpm, 120);
    assert.equal(estimateTempo(onsets([0.3, 1.05, 1.8, 2.55, 3.3, 4.05])).tempoBpm, 80);
    assert.equal(
      estimateTempo(onsets([0, 0.6, 0.9, 1.2, 1.8, 2.1, 2.4, 3.0, 3.6, 3.9])).tempoBpm,
      100,
    );
  });

  test("situa el primer tiempo fuerte en el primer ataque", () => {
    const r = estimateTempo(onsets([0.3, 0.8, 1.3, 1.8, 2.3]));
    assert.ok(Math.abs(r.downbeatOffsetSec - 0.3) < 0.03, `${r.downbeatOffsetSec}`);
  });

  test("la fuerza distingue una figuracion regular de uno irregular", () => {
    const regular = estimateTempo(onsets([0.3, 0.8, 1.3, 1.8, 2.3, 2.8]));
    const caotico = estimateTempo(onsets([0.3, 0.41, 1.07, 1.13, 2.4, 2.93]));
    assert.ok(regular.strength > 0.9, `regular ${regular.strength}`);
    assert.ok(caotico.strength < regular.strength, `caotico ${caotico.strength}`);
  });

  test("prefiere un tempo verosimil entre los multiplos que encajan igual", () => {
    // Ataques cada 0,5 s encajan igual de bien en 60, 120 y 240: la alineacion
    // sola no los distingue y hace falta la ventana perceptiva.
    assert.equal(estimateTempo(onsets([0, 0.5, 1, 1.5, 2, 2.5, 3])).tempoBpm, 120);
  });
});

describe("estimacion de tonalidad", () => {
  function notas(midis: readonly number[], duracion = 1) {
    return midis.map((midi) => ({ midi, durationSec: duracion }));
  }

  test("reconoce una escala mayor y una menor", () => {
    const doMayor = estimateKey(notas([60, 62, 64, 65, 67, 69, 71, 72]));
    assert.equal(doMayor.root, 0);
    assert.equal(doMayor.isMinor, false);

    const laMenor = estimateKey(notas([69, 71, 72, 74, 76, 77, 79, 81]));
    assert.equal(laMenor.root, 9);
    assert.equal(laMenor.isMinor, true);
  });

  test("pesa por duracion, no por numero de ataques", () => {
    // Un bajo repetido muchas veces define menos la tonalidad que una melodia
    // larga: diez Fa# cortos no hacen de la pieza una de Sol mayor.
    const porDuracion = estimateKey([
      ...Array.from({ length: 10 }, () => ({ midi: 66, durationSec: 0.1 })),
      { midi: 60, durationSec: 4 },
      { midi: 64, durationSec: 4 },
      { midi: 67, durationSec: 4 },
    ]);
    assert.equal(porDuracion.root, 0);
  });

  test("una pieza cromatica no afirma ninguna tonalidad con seguridad", () => {
    const cromatica = estimateKey(notas(Array.from({ length: 12 }, (_, i) => 60 + i)));
    assert.ok(cromatica.confidence < 0.3, `confianza ${cromatica.confidence}`);
  });

  test("sin notas no inventa nada", () => {
    assert.deepEqual(estimateKey([]), { root: 0, isMinor: false, confidence: 0 });
  });
});
