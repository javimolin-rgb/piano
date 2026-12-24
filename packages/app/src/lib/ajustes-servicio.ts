/**
 * Donde vive el servicio de transcripcion y con que llave se le habla.
 *
 * Son dos datos que el usuario escribe una vez y deben sobrevivir a cerrar la
 * pestana: tenerlos en memoria obligaba a volver a pegar la URL en cada
 * visita, que en una tableta es teclear a mano una direccion larga.
 *
 * La llave se guarda en el mismo sitio que la URL, y conviene ser claro sobre
 * lo que eso significa: `localStorage` lo lee cualquier codigo que corra en
 * esta pagina. No es un sitio para un secreto de verdad. Esta llave no da
 * acceso a nada del usuario -- solo deja usar su servicio de transcripcion --
 * y la alternativa (pedirla en cada importacion) hace la app inusable en el
 * unico sitio donde el servicio remoto tiene sentido.
 */

const CLAVE = "anything-piano:servicio";

/**
 * Donde escucha el servicio recien arrancado en el propio ordenador.
 *
 * Vive aqui, y no junto al cliente HTTP que lo usa, porque es un ajuste: es el
 * valor con el que empieza el campo que el usuario puede cambiar. Tenerlo en
 * este modulo ademas lo deja sin dependencias, y asi las pruebas pueden
 * cargarlo sin arrastrar el cliente entero.
 */
export const DEFAULT_SERVICE_URL = "http://127.0.0.1:8765";

export interface AjustesDelServicio {
  url: string;
  token: string;
}

export const AJUSTES_POR_DEFECTO: AjustesDelServicio = {
  url: DEFAULT_SERVICE_URL,
  token: "",
};

/** Un almacen con las dos operaciones que hacen falta, para poder probarlo. */
export interface Almacen {
  getItem(clave: string): string | null;
  setItem(clave: string, valor: string): void;
}

/**
 * Lee los ajustes guardados.
 *
 * Cualquier cosa que no sea un objeto con dos cadenas se descarta entera: unos
 * ajustes a medias conectarian con el sitio equivocado, que es peor que
 * empezar de cero.
 */
export function leerAjustes(almacen: Almacen | null): AjustesDelServicio {
  if (!almacen) return AJUSTES_POR_DEFECTO;
  let crudo: string | null;
  try {
    crudo = almacen.getItem(CLAVE);
  } catch {
    return AJUSTES_POR_DEFECTO;
  }
  if (!crudo) return AJUSTES_POR_DEFECTO;
  try {
    const dato = JSON.parse(crudo) as unknown;
    if (typeof dato !== "object" || dato === null) return AJUSTES_POR_DEFECTO;
    const { url, token } = dato as Record<string, unknown>;
    if (typeof url !== "string" || url === "") return AJUSTES_POR_DEFECTO;
    return { url, token: typeof token === "string" ? token : "" };
  } catch {
    return AJUSTES_POR_DEFECTO;
  }
}

/** Guarda los ajustes. Que el navegador no deje no debe romper la sesion. */
export function guardarAjustes(ajustes: AjustesDelServicio, almacen: Almacen | null): void {
  try {
    almacen?.setItem(CLAVE, JSON.stringify(ajustes));
  } catch {
    // Safari en navegacion privada. Los ajustes siguen valiendo esta sesion.
  }
}

/**
 * Si esta URL apunta a otro ordenador.
 *
 * Importa porque cambia lo que hay que explicar: un servicio local no necesita
 * llave y no puede llamarse desde `https`; uno remoto es al reves.
 */
export function esRemoto(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return !["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
  } catch {
    return false;
  }
}

/**
 * Lee unos ajustes puestos en la direccion de la pagina.
 *
 * Existe por una razon concreta: la direccion de un tunel es algo como
 * `https://wire-tracking-gear-pop.trycloudflare.com` y la llave son cuarenta y
 * ocho caracteres al azar. Teclear eso en un iPad, sin equivocarse, es la
 * diferencia entre que esto se use y que no. Asi el ordenador imprime un
 * enlace, se abre en la tableta y queda configurado.
 *
 * Sobre poner la llave en una direccion: queda en el historial del navegador.
 * Se asume a sabiendas. Esta llave no abre nada del usuario -- solo deja usar
 * su propio servicio de transcripcion, y solo mientras el tunel este abierto
 * -- y quien llama a `aplicarAjustesDeLaUrl` la borra de la barra de
 * direcciones en cuanto la guarda, para que no viaje en el `Referer` ni se
 * comparta al enviar el enlace de la pagina.
 */
export function leerAjustesDeLaUrl(busqueda: string): AjustesDelServicio | null {
  let parametros: URLSearchParams;
  try {
    parametros = new URLSearchParams(busqueda);
  } catch {
    return null;
  }
  const url = parametros.get("servicio");
  if (!url) return null;
  // Solo https: un enlace de emparejamiento que apunte a http no va a
  // funcionar desde la pagina publicada, y guardarlo solo sirve para que el
  // fallo aparezca mas tarde y mas lejos de su causa.
  if (!url.startsWith("https://")) return null;
  return { url, token: parametros.get("llave") ?? "" };
}
