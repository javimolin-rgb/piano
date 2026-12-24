import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { mezclar, sanearCancion } from "../src/lib/biblioteca.ts";

/** Lo minimo que la aplicacion da por supuesto al abrir una cancion. */
function cancion(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    meta: { id: "x", title: "Prueba", source: { kind: "midi", reference: "x" }, createdAt: "2026-01-01T00:00:00.000Z" },
    tempoBpm: 100,
    timeSignature: [4, 4],
    keyRoot: 0,
    keyIsMinor: false,
    notes: [{ id: 0, midi: 60, startSec: 0, endSec: 1 }],
    events: [{ index: 0, startSec: 0, noteIds: [0] }],
    sections: [{ index: 0, label: "A", startSec: 0, endSec: 1 }],
    lowestMidi: 60,
    highestMidi: 60,
    durationSec: 1,
    provenance: { transcriptionModel: "t", pipelineVersion: "t" },
    ...extra,
  };
}

describe("lo que se lee del almacen puede ser cualquier cosa", () => {
  test("una cancion entera pasa", () => {
    assert.ok(sanearCancion(cancion()));
  });

  test("lo que ni siquiera es un objeto se descarta", () => {
    for (const basura of [null, undefined, 7, "cancion", [], true]) {
      assert.equal(sanearCancion(basura), null, String(basura));
    }
  });

  test("sin identidad no sirve: es la clave con la que se guarda y se abre", () => {
    assert.equal(sanearCancion(cancion({ meta: { title: "x" } })), null);
    assert.equal(
      sanearCancion(cancion({ meta: { id: "", title: "x", createdAt: "" } })),
      null,
      "un id vacio tampoco",
    );
  });

  test("una cancion sin notas no se puede tocar", () => {
    assert.equal(sanearCancion(cancion({ notes: [] })), null);
    assert.equal(sanearCancion(cancion({ notes: "muchas" })), null);
  });

  test("sin secciones no hay por donde entrar", () => {
    assert.equal(sanearCancion(cancion({ sections: [] })), null);
  });

  test("un tempo imposible dividiria por cero al pintar el compas", () => {
    for (const malo of [0, -100, Number.NaN, Number.POSITIVE_INFINITY, "100"]) {
      assert.equal(sanearCancion(cancion({ tempoBpm: malo })), null, String(malo));
    }
  });

  test("un compas que no son dos numeros rompe la rejilla", () => {
    assert.equal(sanearCancion(cancion({ timeSignature: [4] })), null);
    assert.equal(sanearCancion(cancion({ timeSignature: "4/4" })), null);
  });

  test("una nota a medio escribir invalida la cancion entera", () => {
    // Pasa de verdad: una escritura interrumpida deja objetos truncados.
    assert.equal(sanearCancion(cancion({ notes: [{ id: 0, midi: 60 }] })), null);
    assert.equal(sanearCancion(cancion({ notes: [{ startSec: 0 }] })), null);
  });

  test("una duracion que no es numero deja la barra de tiempo en blanco", () => {
    assert.equal(sanearCancion(cancion({ durationSec: null })), null);
  });
});

describe("mezclar lo guardado con los ejemplos", () => {
  const demo = [
    { meta: { id: "demo-1", title: "Ejemplo" } },
    { meta: { id: "demo-2", title: "Otro" } },
  ] as never[];

  test("sin nada guardado quedan los ejemplos", () => {
    assert.deepEqual(
      mezclar([], demo).map((s) => s.meta.id),
      ["demo-1", "demo-2"],
    );
  });

  test("lo guardado va primero: es lo que el usuario acaba de traer", () => {
    const mias = [{ meta: { id: "mia" } }] as never[];
    assert.deepEqual(
      mezclar(mias, demo).map((s) => s.meta.id),
      ["mia", "demo-1", "demo-2"],
    );
  });

  test("una cancion propia con el id de un ejemplo gana, y no sale dos veces", () => {
    const mias = [{ meta: { id: "demo-1", title: "La mia" } }] as never[];
    const salida = mezclar(mias, demo);
    assert.deepEqual(salida.map((s) => s.meta.id), ["demo-1", "demo-2"]);
    assert.equal(salida[0]!.meta.title, "La mia");
  });
});
