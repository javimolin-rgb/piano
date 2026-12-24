import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  AJUSTES_POR_DEFECTO,
  esRemoto,
  guardarAjustes,
  leerAjustes,
  leerAjustesDeLaUrl,
} from "../src/lib/ajustes-servicio.ts";

function almacen(inicial: Record<string, string> = {}, rompe = false) {
  const datos = new Map(Object.entries(inicial));
  return {
    datos,
    getItem(c: string) {
      if (rompe) throw new Error("bloqueado");
      return datos.get(c) ?? null;
    },
    setItem(c: string, v: string) {
      if (rompe) throw new Error("bloqueado");
      datos.set(c, v);
    },
  };
}

describe("ajustes del servicio", () => {
  test("sin nada guardado se usa el servicio local", () => {
    assert.deepEqual(leerAjustes(almacen()), AJUSTES_POR_DEFECTO);
  });

  test("lo guardado vuelve tal cual", () => {
    const a = almacen();
    guardarAjustes({ url: "https://piano.fly.dev", token: "abc" }, a);
    assert.deepEqual(leerAjustes(a), { url: "https://piano.fly.dev", token: "abc" });
  });

  test("un navegador que no deja guardar no rompe nada", () => {
    const a = almacen({}, true);
    guardarAjustes({ url: "https://x", token: "y" }, a);
    assert.deepEqual(leerAjustes(a), AJUSTES_POR_DEFECTO);
  });

  test("sin almacen tampoco", () => {
    guardarAjustes({ url: "https://x", token: "y" }, null);
    assert.deepEqual(leerAjustes(null), AJUSTES_POR_DEFECTO);
  });

  test("unos ajustes a medias se descartan enteros", () => {
    // Conectar con el sitio equivocado es peor que empezar de cero.
    for (const basura of ['{"token":"solo"}', '{"url":""}', "no es json", "[]", "7"]) {
      assert.deepEqual(leerAjustes(almacen({ "anything-piano:servicio": basura })), AJUSTES_POR_DEFECTO, basura);
    }
  });

  test("una llave que no es texto se ignora, pero la URL vale", () => {
    const a = almacen({ "anything-piano:servicio": '{"url":"https://x","token":42}' });
    assert.deepEqual(leerAjustes(a), { url: "https://x", token: "" });
  });

  test("se distingue el servicio de casa del de fuera", () => {
    assert.equal(esRemoto("http://127.0.0.1:8765"), false);
    assert.equal(esRemoto("http://localhost:8765"), false);
    assert.equal(esRemoto("https://piano.fly.dev"), true);
    assert.equal(esRemoto("no es una url"), false, "lo que no se entiende no se da por remoto");
  });
});

describe("ajustes puestos en la direccion de la pagina", () => {
  test("se leen la direccion y la llave", () => {
    assert.deepEqual(leerAjustesDeLaUrl("?servicio=https://t.trycloudflare.com&llave=abc"), {
      url: "https://t.trycloudflare.com",
      token: "abc",
    });
  });

  test("sin servicio no hay nada que aplicar", () => {
    assert.equal(leerAjustesDeLaUrl(""), null);
    assert.equal(leerAjustesDeLaUrl("?otra=cosa"), null);
    assert.equal(leerAjustesDeLaUrl("?servicio="), null);
  });

  test("una direccion http se descarta", () => {
    // Desde la pagina publicada no va a funcionar; guardarla solo retrasa el
    // fallo y lo aleja de su causa.
    assert.equal(leerAjustesDeLaUrl("?servicio=http://127.0.0.1:8765&llave=x"), null);
  });

  test("sin llave vale: un servicio puede no pedirla", () => {
    assert.deepEqual(leerAjustesDeLaUrl("?servicio=https://x"), { url: "https://x", token: "" });
  });

  test("una direccion con caracteres escapados vuelve entera", () => {
    const url = "https://a-b-c.trycloudflare.com";
    const q = `?servicio=${encodeURIComponent(url)}&llave=${encodeURIComponent("a+b/c=")}`;
    assert.deepEqual(leerAjustesDeLaUrl(q), { url, token: "a+b/c=" });
  });
});
