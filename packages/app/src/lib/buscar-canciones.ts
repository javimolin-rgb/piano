/**
 * Encontrar una cancion escribiendo su nombre.
 *
 * Lo que de verdad quiere quien abre "importar" no es un archivo: es una
 * cancion. Pedirle una URL le obliga a salir de la app, buscarla el mismo,
 * copiar el enlace y volver, y encima a acertar con el video correcto entre
 * veinte versiones.
 *
 * Los enlaces no dependen de ningun servicio
 * -------------------------------------------
 * Lo primero que hace esto, y lo unico que no puede fallar, es construir la
 * busqueda en cada plataforma a partir del texto escrito. No hace falta
 * preguntarle a nadie: una busqueda de YouTube es una URL con el texto dentro.
 * Asi, aunque el catalogo este caido, limitando o haya cambiado de politica, la
 * pantalla sigue haciendo lo que se le pide.
 *
 * El catalogo solo afina
 * ----------------------
 * Encima de eso, cuando se puede, se consulta un catalogo para ofrecer las
 * versiones concretas: con el titulo y el interprete **canonicos** los enlaces
 * aciertan mucho mas -- buscar "Clair de Lune Walter Gieseking" encuentra esa
 * grabacion, y "clair de lune" a secas encuentra cualquier cosa.
 *
 * Por que MusicBrainz y no Apple, Deezer ni la API de YouTube
 * -----------------------------------------------------------
 * La app se publica como pagina estatica: no hay servidor donde esconder una
 * clave, y una clave metida en el paquete que descarga el navegador es una
 * clave publica. Eso descarta la API de datos de YouTube y la de Spotify.
 *
 * De las que no piden clave, se probaron las tres desde un navegador de verdad,
 * que es la unica prueba que vale:
 *
 *     Apple (itunes.apple.com)  403 a cualquier navegador, y con agente de iPad
 *                              redirige a `musics://` para abrir su app, que un
 *                              `fetch` no puede seguir. Desde `curl` contesta
 *                              200, que es justo la trampa: parece que sirve.
 *     Deezer                   no manda cabeceras de otro origen: "failed to fetch".
 *     MusicBrainz              200, con `access-control-allow-origin: *`.
 *
 * MusicBrainz limita a una consulta por segundo y contesta 503 cuando se pasa,
 * asi que eso se trata como lo que es -- "ocupado, prueba otra vez" -- y no como
 * una averia.
 */

/** Una cancion del catalogo, ya normalizada. */
export interface CancionEncontrada {
  /** Identificador del catalogo; sirve de clave de lista. */
  id: string;
  titulo: string;
  artista: string;
  /** Disco o recopilacion donde aparece, si el catalogo lo dice. */
  album: string | null;
  duracionSec: number | null;
}

/** Un sitio donde escuchar la cancion. */
export interface EnlaceDePlataforma {
  plataforma: string;
  url: string;
}

export interface OpcionesDeBusqueda {
  /** Cuantos resultados pedir. Con ocho sobra para elegir version. */
  limite?: number;
  /** Para cancelar una busqueda que ya no interesa porque se sigue escribiendo. */
  signal?: AbortSignal;
  /** Inyectable para poder probar sin red. */
  fetch?: typeof globalThis.fetch;
}

/** Fallo de busqueda con un motivo que se le puede ensenar a una persona. */
export class ErrorDeBusqueda extends Error {}

const CATALOGO = "https://musicbrainz.org/ws/2/recording";

const LIMITE_POR_DEFECTO = 8;

interface GrabacionDelCatalogo {
  id?: string;
  title?: string;
  length?: number;
  /** Relevancia que le da el catalogo, de 0 a 100. */
  score?: number;
  "artist-credit"?: Array<{ name?: string; artist?: { name?: string } }>;
  releases?: Array<{ title?: string }>;
}

/**
 * Busca canciones por nombre.
 *
 * Devuelve lista vacia si no hay coincidencias; eso no es un error y la
 * pantalla lo trata distinto que un fallo de red, porque los enlaces a las
 * plataformas siguen sirviendo igual.
 */
/** Veces que se vuelve a intentar cuando el catalogo dice "ocupado". */
const REINTENTOS = 2;

function esDeEspera(estado: number): boolean {
  return estado === 503 || estado === 429;
}

/** Cuanto esperar antes de reintentar, acotado para no dejar la app colgada. */
function segundosDeEspera(cabecera: string | null): number {
  const dicho = Number(cabecera);
  if (!Number.isFinite(dicho) || dicho <= 0) return 1100;
  return Math.min(5000, Math.max(500, dicho * 1000));
}

function dormir(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("cancelada", "AbortError"));
      return;
    }
    const id = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(id);
        reject(new DOMException("cancelada", "AbortError"));
      },
      { once: true },
    );
  });
}

async function pedirUnaVez(
  pedir: typeof globalThis.fetch,
  url: string,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    return await pedir(url, { signal });
  } catch (error: unknown) {
    // Una cancelacion no es un fallo: la provoca el propio usuario al buscar
    // otra cosa, y se deja pasar para que quien llama la ignore.
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ErrorDeBusqueda("No se pudo contactar con el catalogo.");
  }
}

export async function buscarCanciones(
  texto: string,
  opciones: OpcionesDeBusqueda = {},
): Promise<CancionEncontrada[]> {
  const consulta = texto.trim();
  if (!consulta) return [];

  const pedir = opciones.fetch ?? globalThis.fetch;
  // Se piden mas grabaciones de las que se ensenan porque el catalogo devuelve
  // la misma cancion muchas veces, una por disco en que aparece.
  const pedidas = (opciones.limite ?? LIMITE_POR_DEFECTO) * 3;
  const url =
    `${CATALOGO}?query=${encodeURIComponent(consulta)}&fmt=json&limit=${pedidas}`;

  // El catalogo acepta una consulta por segundo y contesta 503 en cuanto se
  // pasa, con una cabecera que dice cuanto esperar. Medido contra el catalogo
  // real, dos de cada tres consultas seguidas se iban en 503, y una sola
  // reintentada seguia fallando a veces. Con dos reintentos y esperas
  // crecientes -- poco mas de cuatro segundos en el peor caso, con el
  // indicador girando -- la busqueda deja de ser una loteria.
  let respuesta = await pedirUnaVez(pedir, url, opciones.signal);
  for (let intento = 1; intento <= REINTENTOS && esDeEspera(respuesta.status); intento += 1) {
    await dormir(
      segundosDeEspera(respuesta.headers.get("retry-after")) * intento,
      opciones.signal,
    );
    respuesta = await pedirUnaVez(pedir, url, opciones.signal);
  }

  if (esDeEspera(respuesta.status)) {
    throw new ErrorDeBusqueda(
      "El catalogo esta ocupado. Espera un momento y prueba otra vez.",
    );
  }
  if (!respuesta.ok) {
    throw new ErrorDeBusqueda(`El catalogo respondio ${respuesta.status}.`);
  }

  let datos: { recordings?: GrabacionDelCatalogo[] };
  try {
    datos = (await respuesta.json()) as { recordings?: GrabacionDelCatalogo[] };
  } catch {
    throw new ErrorDeBusqueda("El catalogo devolvio algo que no se entiende.");
  }

  // Por relevancia, de mas a menos.
  //
  // El orden en que llegan no siempre la respeta: buscando "yesterday beatles"
  // la primera grabacion que devolvia era una version de un coro de ninos. Se
  // ordena de forma defensiva -- si el catalogo dejase de mandar la relevancia,
  // `??` deja el orden tal como venia en vez de barajarlo.
  const grabaciones = [...(datos.recordings ?? [])].sort(
    (a, b) => (b.score ?? 0) - (a.score ?? 0),
  );

  const vistas = new Set<string>();
  const canciones: CancionEncontrada[] = [];

  for (const g of grabaciones) {
    const titulo = g.title?.trim();
    const artista = (g["artist-credit"] ?? [])
      .map((c) => c.name ?? c.artist?.name ?? "")
      .filter(Boolean)
      .join(", ")
      .trim();
    if (!titulo || !artista) continue;

    // El catalogo lista una grabacion por cada disco en que aparece, asi que
    // "Yesterday" de los Beatles sale veinte veces. Para elegir version lo que
    // importa es la pareja titulo-interprete, no en que recopilatorio esta.
    const clave = `${titulo.toLowerCase()}|${artista.toLowerCase()}`;
    if (vistas.has(clave)) continue;
    vistas.add(clave);

    canciones.push({
      id: g.id ?? clave,
      titulo,
      artista,
      album: g.releases?.[0]?.title?.trim() ?? null,
      duracionSec: typeof g.length === "number" ? Math.round(g.length / 1000) : null,
    });

    if (canciones.length >= (opciones.limite ?? LIMITE_POR_DEFECTO)) break;
  }

  return canciones;
}

/**
 * Donde escuchar algo.
 *
 * Son busquedas, no identificadores: nadie puede saber desde aqui cual es el
 * video de YouTube de una cancion sin preguntarselo a YouTube con una clave. Lo
 * que hace que acierten es llevar el titulo y el interprete canonicos cuando se
 * conocen; con el texto suelto funcionan igual, solo que mas a ciegas.
 */
export function enlacesDePlataformas(
  titulo: string,
  artista = "",
): EnlaceDePlataforma[] {
  const consulta = `${titulo} ${artista}`.trim();
  const q = encodeURIComponent(consulta);
  return [
    {
      plataforma: "YouTube",
      url: `https://www.youtube.com/results?search_query=${q}`,
    },
    {
      // Esta es una app de piano: quien busca una cancion aqui casi siempre
      // quiere la version a piano solo, no la del disco.
      plataforma: "YouTube · piano",
      url: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${consulta} piano solo`)}`,
    },
    {
      plataforma: "Spotify",
      url: `https://open.spotify.com/search/${q}`,
    },
    {
      plataforma: "Apple Music",
      url: `https://music.apple.com/search?term=${q}`,
    },
  ];
}

/**
 * Localizador para que el servicio traiga la cancion sin que nadie copie una URL.
 *
 * `yt-dlp` sabe resolver `ytsearch1:` por su cuenta, asi que basta con darle el
 * titulo y el interprete. Se queda con el primer resultado, y por eso la
 * pantalla ensena despues **que** video acabo usando: a veces el primero no es
 * el que uno queria, y es mejor verlo que adivinarlo.
 */
export function localizadorDeBusqueda(titulo: string, artista = ""): string {
  return `ytsearch:${`${titulo} ${artista}`.trim()}`;
}
