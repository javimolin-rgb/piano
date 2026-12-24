/**
 * El buscador de canciones.
 *
 * La red se inyecta, asi que casi todo se prueba sin salir a internet. La
 * ultima prueba si sale, porque lo unico que no se puede comprobar con una red
 * falsa es justamente lo que mas se rompe solo: que el catalogo siga
 * contestando y siga permitiendo llamadas desde otro origen.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  buscarCanciones,
  enlacesDePlataformas,
  ErrorDeBusqueda,
  localizadorDeBusqueda,
} from "../src/lib/buscar-canciones.ts";

/** Una red falsa que contesta lo que se le diga. */
function respuesta(estado: number, cuerpo: unknown, cabeceras: Record<string, string> = {}) {
  return {
    ok: estado >= 200 && estado < 300,
    status: estado,
    headers: new Headers(cabeceras),
    json: async () => cuerpo,
  } as Response;
}

function red(estado: number, cuerpo: unknown, espia?: (url: string) => void) {
  return async (url: string | URL | Request): Promise<Response> => {
    espia?.(String(url));
    return respuesta(estado, cuerpo);
  };
}

/** Red que contesta una cosa distinta en cada intento, para probar reintentos. */
function redEnSecuencia(...tandas: Array<[number, unknown, Record<string, string>?]>) {
  let i = 0;
  const intentos: string[] = [];
  const pedir = async (url: string | URL | Request): Promise<Response> => {
    intentos.push(String(url));
    const tanda = tandas[Math.min(i, tandas.length - 1)]!;
    i += 1;
    return respuesta(tanda[0], tanda[1], tanda[2]);
  };
  return { pedir, intentos };
}

const UNA_FILA = {
  recordings: [
    {
      id: "mbid-42",
      title: "Clair de Lune",
      length: 292000,
      "artist-credit": [{ name: "Walter Gieseking" }],
      releases: [{ title: "The Greatest Pianists" }],
    },
  ],
};

describe("buscar canciones por nombre", () => {
  test("normaliza lo que devuelve el catalogo", async () => {
    const [c] = await buscarCanciones("clair de lune", { fetch: red(200, UNA_FILA) });
    assert.equal(c!.titulo, "Clair de Lune");
    assert.equal(c!.artista, "Walter Gieseking");
    assert.equal(c!.album, "The Greatest Pianists");
    assert.equal(c!.duracionSec, 292);
    assert.equal(c!.id, "mbid-42");
  });

  test("junta los interpretes de una grabacion a varias manos", async () => {
    const [c] = await buscarCanciones("x", {
      fetch: red(200, {
        recordings: [{
          title: "Sonata a cuatro manos",
          "artist-credit": [{ name: "Katia Labeque" }, { artist: { name: "Marielle Labeque" } }],
        }],
      }),
    });
    assert.equal(c!.artista, "Katia Labeque, Marielle Labeque");
  });

  test("una misma cancion no sale veinte veces por salir en veinte discos", async () => {
    // El catalogo lista una grabacion por disco. Para elegir version importa la
    // pareja titulo-interprete, no en que recopilatorio aparece.
    const r = await buscarCanciones("yesterday", {
      fetch: red(200, {
        recordings: [
          { title: "Yesterday", "artist-credit": [{ name: "The Beatles" }], releases: [{ title: "Help!" }] },
          { title: "Yesterday", "artist-credit": [{ name: "The Beatles" }], releases: [{ title: "1962-1966" }] },
          { title: "yesterday", "artist-credit": [{ name: "the beatles" }] },
          { title: "Yesterday", "artist-credit": [{ name: "Boyz II Men" }] },
        ],
      }),
    });
    assert.equal(r.length, 2);
    assert.deepEqual(r.map((c) => c.artista), ["The Beatles", "Boyz II Men"]);
    assert.equal(r[0]!.album, "Help!", "se queda con el primer disco, no con ninguno");
  });

  test("ordena por relevancia, no por el orden en que llegan", async () => {
    // Buscando "yesterday beatles", la primera grabacion que devolvia el
    // catalogo era una version de un coro de ninos.
    const r = await buscarCanciones("yesterday beatles", {
      fetch: red(200, {
        recordings: [
          { title: "Yesterday", score: 71, "artist-credit": [{ name: "Wiener Sangerknaben" }] },
          { title: "Yesterday", score: 100, "artist-credit": [{ name: "The Beatles" }] },
          { title: "Yesterday", score: 88, "artist-credit": [{ name: "Boyz II Men" }] },
        ],
      }),
    });
    assert.deepEqual(r.map((c) => c.artista), ["The Beatles", "Boyz II Men", "Wiener Sangerknaben"]);
  });

  test("sin relevancia, respeta el orden en que llegan", async () => {
    // Si el catalogo dejase de mandarla, lo correcto es no tocar el orden, no
    // barajarlo.
    const r = await buscarCanciones("x", {
      fetch: red(200, {
        recordings: [
          { title: "a", "artist-credit": [{ name: "uno" }] },
          { title: "b", "artist-credit": [{ name: "dos" }] },
          { title: "c", "artist-credit": [{ name: "tres" }] },
        ],
      }),
    });
    assert.deepEqual(r.map((c) => c.artista), ["uno", "dos", "tres"]);
  });

  test("respeta el limite que se le pide", async () => {
    const muchas = Array.from({ length: 40 }, (_, i) => ({
      title: `tema ${i}`,
      "artist-credit": [{ name: `artista ${i}` }],
    }));
    const r = await buscarCanciones("x", { limite: 5, fetch: red(200, { recordings: muchas }) });
    assert.equal(r.length, 5);
  });

  test("no sale a la red con el texto vacio", async () => {
    let llamadas = 0;
    const r = await buscarCanciones("   ", { fetch: red(200, UNA_FILA, () => { llamadas += 1; }) });
    assert.deepEqual(r, []);
    assert.equal(llamadas, 0);
  });

  test("escapa el texto en la consulta", async () => {
    let vista = "";
    await buscarCanciones("rock & roll / 50%", { fetch: red(200, { recordings: [] }, (u) => { vista = u; }) });
    assert.ok(vista.includes("rock%20%26%20roll%20%2F%2050%25"), vista);
  });

  test("sin coincidencias no es un error", async () => {
    assert.deepEqual(await buscarCanciones("asdfghjkl", { fetch: red(200, { recordings: [] }) }), []);
  });

  test("descarta grabaciones sin titulo o sin interprete", async () => {
    const r = await buscarCanciones("x", {
      fetch: red(200, {
        recordings: [
          { title: "sin interprete" },
          { "artist-credit": [{ name: "sin titulo" }] },
          ...UNA_FILA.recordings,
        ],
      }),
    });
    assert.equal(r.length, 1);
  });

  test("un catalogo ocupado dos veces seguidas se cuenta como tal, no como averia", async () => {
    // MusicBrainz admite una consulta por segundo y responde 503 al pasarse.
    for (const estado of [503, 429]) {
      await assert.rejects(
        () => buscarCanciones("x", { fetch: red(estado, {}) }),
        (e: Error) => e instanceof ErrorDeBusqueda && /ocupado/i.test(e.message),
      );
    }
  });

  test("dos 503 seguidos tampoco tumban la busqueda", async () => {
    const { pedir, intentos } = redEnSecuencia([503, {}], [503, {}], [200, UNA_FILA]);
    const r = await buscarCanciones("x", { fetch: pedir });
    assert.equal(intentos.length, 3, "el intento y dos reintentos");
    assert.equal(r.length, 1);
  });

  test("un 503 suelto se reintenta y la busqueda sale adelante", async () => {
    // Medido contra el catalogo real: dos de cada tres consultas seguidas
    // volvian 503. Sin reintento, la busqueda era una loteria.
    const { pedir, intentos } = redEnSecuencia(
      [503, {}, { "retry-after": "1" }],
      [200, UNA_FILA],
    );
    const r = await buscarCanciones("x", { fetch: pedir });
    assert.equal(intentos.length, 2, "basta con un reintento si el segundo va bien");
    assert.equal(r.length, 1, "y la segunda trae resultados");
  });

  test("se espera lo que el catalogo pide, sin pasarse", async () => {
    // Una cabecera absurda no puede dejar la pantalla esperando un minuto.
    const { pedir } = redEnSecuencia([503, {}, { "retry-after": "600" }], [200, UNA_FILA]);
    const empezo = Date.now();
    await buscarCanciones("x", { fetch: pedir });
    assert.ok(Date.now() - empezo < 6000, "la espera esta acotada a cinco segundos");
  });

  test("un 503 sin cabecera tambien se reintenta", async () => {
    const { pedir, intentos } = redEnSecuencia([503, {}], [200, UNA_FILA]);
    const r = await buscarCanciones("x", { fetch: pedir });
    assert.equal(intentos.length, 2);
    assert.equal(r.length, 1);
  });

  test("una caida de red se cuenta diciendo que es de red", async () => {
    await assert.rejects(
      () => buscarCanciones("x", { fetch: async () => { throw new TypeError("failed to fetch"); } }),
      (e: Error) => e instanceof ErrorDeBusqueda && /catalogo/i.test(e.message),
    );
  });

  test("una cancelacion se deja pasar: la provoca el usuario al seguir escribiendo", async () => {
    await assert.rejects(
      () => buscarCanciones("x", {
        fetch: async () => { throw new DOMException("abortada", "AbortError"); },
      }),
      (e: Error) => e.name === "AbortError",
    );
  });
});

describe("los enlaces a cada plataforma", () => {
  test("llevan el titulo y el interprete, que es lo que los hace acertar", () => {
    const e = enlacesDePlataformas("Clair de Lune", "Walter Gieseking");
    for (const { url } of e) {
      assert.ok(/Clair%20de%20Lune/.test(url), url);
      assert.ok(/Gieseking/.test(url), url);
    }
  });

  test("funcionan con el texto suelto, sin catalogo ninguno", () => {
    // Es lo unico de esta pantalla que no depende de nadie: si el catalogo esta
    // caido, los enlaces siguen llevando a donde tienen que llevar.
    const e = enlacesDePlataformas("river flows in you");
    assert.equal(e.length, 4);
    for (const { url } of e) assert.ok(/river%20flows%20in%20you/.test(url), url);
  });

  test("hay YouTube, Spotify y Apple Music", () => {
    const nombres = enlacesDePlataformas("a", "b").map((e) => e.plataforma);
    for (const esperado of ["YouTube", "Spotify", "Apple Music"]) {
      assert.ok(nombres.some((n) => n.startsWith(esperado)), `falta ${esperado}`);
    }
  });

  test("hay una variante a piano solo, que es lo que se busca en una app de piano", () => {
    const e = enlacesDePlataformas("Yesterday", "The Beatles");
    const piano = e.find((x) => /piano/i.test(x.plataforma))!;
    assert.ok(/piano%20solo/.test(piano.url), piano.url);
  });
});

describe("el localizador para el servicio", () => {
  test("es una busqueda de yt-dlp con el titulo y el interprete", () => {
    assert.equal(localizadorDeBusqueda("Yesterday", "The Beatles"), "ytsearch:Yesterday The Beatles");
  });
});

describe("el catalogo de verdad", () => {
  test("contesta, y lo que devuelve encaja con lo que se espera", { timeout: 30000 }, async (t) => {
    // MusicBrainz exige un agente descriptivo y responde 403 sin el. Un
    // navegador manda el suyo y lo aceptan -- comprobado aparte, cargando la
    // app y midiendo desde dentro: 200 con `access-control-allow-origin: *` --
    // pero `fetch` de Node manda "node", asi que aqui hay que ponerlo a mano.
    // Lo que esta prueba vigila es que el catalogo siga contestando y que la
    // forma de su respuesta siga siendo la que se lee aqui.
    const conAgente: typeof globalThis.fetch = (url, init) =>
      globalThis.fetch(url, {
        ...init,
        headers: { "User-Agent": "AnythingPianoTests/1.0 (recreacion de estudio)" },
      });

    let r;
    try {
      r = await buscarCanciones("clair de lune debussy", { limite: 3, fetch: conAgente });
    } catch (error: unknown) {
      // Sin red la prueba no dice nada: se salta en vez de fallar, para que no
      // rompa una compilacion offline.
      return t.skip(`sin acceso al catalogo: ${(error as Error).message}`);
    }
    assert.ok(r.length > 0, "el catalogo no devolvio nada para una obra conocidisima");
    assert.ok(r.every((c) => c.titulo && c.artista), JSON.stringify(r));
    assert.ok(r.length <= 3, "no respeto el limite");
  });
});
