import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  type Almacen,
  REPETICIONES_POR_SECCION,
  fraccionAprendida,
  guardarRepeticiones,
  leerProgreso,
  seccionAprendida,
  seccionSiguiente,
} from "../src/lib/progreso.ts";

/** Almacen de mentira, con la opcion de fallar como falla un navegador real. */
function almacen(inicial: Record<string, string> = {}, rompe?: "leer" | "escribir"): Almacen {
  const datos = { ...inicial };
  return {
    getItem(k) {
      if (rompe === "leer") throw new Error("bloqueado");
      return datos[k] ?? null;
    },
    setItem(k, v) {
      if (rompe === "escribir") throw new Error("lleno");
      datos[k] = v;
    },
  };
}

describe("progreso guardado", () => {
  test("una cancion sin historial empieza vacia", () => {
    assert.deepEqual(leerProgreso("x", almacen()), {});
  });

  test("lo apuntado se vuelve a leer", () => {
    const a = almacen();
    guardarRepeticiones("x", 0, 2, a);
    assert.deepEqual(leerProgreso("x", a), { 0: 2 });
  });

  test("cada cancion lleva su cuenta", () => {
    const a = almacen();
    guardarRepeticiones("una", 0, 3, a);
    guardarRepeticiones("otra", 0, 1, a);
    assert.deepEqual(leerProgreso("una", a), { 0: 3 });
    assert.deepEqual(leerProgreso("otra", a), { 0: 1 });
  });

  test("volver a una seccion aprendida y dejarla a medias no desaprende", () => {
    const a = almacen();
    guardarRepeticiones("x", 1, 3, a);
    guardarRepeticiones("x", 1, 1, a);
    assert.deepEqual(leerProgreso("x", a), { 1: 3 });
  });

  test("sin almacen la sesion sigue: se pierde al recargar, no al tocar", () => {
    // Un navegador puede prohibir el almacen. La cuenta de la sesion en curso
    // tiene que seguir siendo correcta: lo que se pierde es la memoria entre
    // visitas, no el progreso de lo que se esta tocando ahora.
    assert.deepEqual(leerProgreso("x", null), {});
    assert.deepEqual(guardarRepeticiones("x", 0, 2, null), { 0: 2 });
  });

  test("un almacen que lanza al leer se trata como vacio", () => {
    assert.deepEqual(leerProgreso("x", almacen({}, "leer")), {});
  });

  test("un almacen lleno pierde el apunte pero no la sesion", () => {
    const a = almacen({}, "escribir");
    assert.doesNotThrow(() => guardarRepeticiones("x", 0, 2, a));
  });

  test("basura guardada por otro no tumba la pantalla", () => {
    const clave = "anything-piano:progreso:x";
    for (const basura of ["{", "null", "[1,2]", '"hola"', "7"]) {
      assert.deepEqual(leerProgreso("x", almacen({ [clave]: basura })), {}, basura);
    }
  });

  test("se descartan las entradas con forma imposible, no el archivo entero", () => {
    const clave = "anything-piano:progreso:x";
    const datos = JSON.stringify({ 0: 2, 1: "tres", "-1": 9, dos: 4, 3: Infinity, 4: -1 });
    assert.deepEqual(leerProgreso("x", almacen({ [clave]: datos })), { 0: 2 });
  });
});

describe("cual toca ahora", () => {
  test("con nada hecho, la primera", () => {
    assert.equal(seccionSiguiente({}, 4), 0);
  });

  test("la primera sin terminar, aunque una posterior ya este hecha", () => {
    assert.equal(seccionSiguiente({ 0: 3, 1: 1, 2: 3 }, 4), 1);
  });

  test("con todas aprendidas no hay siguiente: toca la cancion entera", () => {
    assert.equal(seccionSiguiente({ 0: 3, 1: 3 }, 2), null);
  });

  test("una seccion esta aprendida al llegar a las repeticiones pedidas", () => {
    assert.ok(!seccionAprendida({ 0: 2 }, 0));
    assert.ok(seccionAprendida({ 0: REPETICIONES_POR_SECCION }, 0));
    assert.ok(seccionAprendida({ 0: 9 }, 0), "pasarse tambien cuenta");
  });
});

describe("cuanto se lleva aprendido", () => {
  test("nada y todo", () => {
    assert.equal(fraccionAprendida({}, 4), 0);
    assert.equal(fraccionAprendida({ 0: 3, 1: 3 }, 2), 1);
  });

  test("las repeticiones a medias cuentan a medias", () => {
    assert.ok(Math.abs(fraccionAprendida({ 0: 3, 1: 0 }, 2) - 0.5) < 1e-9);
    assert.ok(Math.abs(fraccionAprendida({ 0: 0 }, 1) - 0) < 1e-9);
    assert.ok(Math.abs(fraccionAprendida({ 0: 1 }, 1) - 1 / 3) < 1e-9);
  });

  test("pasarse de repeticiones no da mas del 100%", () => {
    assert.equal(fraccionAprendida({ 0: 50 }, 1), 1);
  });

  test("una cancion sin secciones no divide por cero", () => {
    assert.equal(fraccionAprendida({}, 0), 0);
  });
});
