/**
 * Biblioteca guardada: las canciones transcritas sobreviven a cerrar la app.
 *
 * Transcribir una cancion cuesta minutos de descarga y analisis. Perderla al
 * recargar la pagina no es una molestia, es tirar ese trabajo -- y en una
 * tableta, donde la pestana se descarta sola al cambiar de app, pasa sin que
 * nadie toque nada.
 *
 * Se usa **IndexedDB** y no `localStorage`: una cancion ocupa unos 0,27 KB por
 * nota, asi que una pieza de tres minutos ronda los 400 KB y media docena se
 * come los 5 MB que `localStorage` concede. IndexedDB no tiene ese techo y
 * guarda objetos sin pasar por texto.
 *
 * Todo lo que sale de aqui pasa por `sanearCancion`. Lo guardado es de otra
 * version de la app, de otro dia o de una escritura a medias: una sola
 * cancion mal formada no puede dejar la biblioteca sin abrir.
 */

import type { Song } from "@anything-piano/core";

const BASE = "anything-piano";
const ALMACEN = "canciones";
const VERSION = 1;

/** Lo que la aplicacion necesita de la biblioteca. */
export interface Biblioteca {
  todas(): Promise<Song[]>;
  guardar(song: Song): Promise<void>;
  borrar(id: string): Promise<void>;
}

/**
 * Comprueba que un objeto guardado sigue siendo una cancion utilizable.
 *
 * No valida nota por nota: eso costaria mas que cargarla. Comprueba lo que la
 * aplicacion da por supuesto nada mas abrirla -- identidad, notas, secciones,
 * compas -- porque es lo que la haria fallar al pintarla.
 */
export function sanearCancion(dato: unknown): Song | null {
  if (typeof dato !== "object" || dato === null) return null;
  const c = dato as Partial<Song>;
  if (typeof c.meta !== "object" || c.meta === null) return null;
  if (typeof c.meta.id !== "string" || c.meta.id === "") return null;
  if (typeof c.meta.title !== "string") return null;
  if (!Array.isArray(c.notes) || c.notes.length === 0) return null;
  if (!Array.isArray(c.events)) return null;
  if (!Array.isArray(c.sections) || c.sections.length === 0) return null;
  if (typeof c.tempoBpm !== "number" || !Number.isFinite(c.tempoBpm) || c.tempoBpm <= 0) {
    return null;
  }
  if (!Array.isArray(c.timeSignature) || c.timeSignature.length !== 2) return null;
  if (typeof c.durationSec !== "number" || !Number.isFinite(c.durationSec)) return null;
  for (const nota of c.notes) {
    if (typeof nota?.midi !== "number" || typeof nota?.startSec !== "number") return null;
  }
  return c as Song;
}

/**
 * Junta las canciones guardadas con las de demostracion, sin repetir.
 *
 * Gana la guardada: si alguien importa una pieza con el mismo identificador
 * que una de ejemplo, la suya es la que quiere ver.
 */
export function mezclar(guardadas: readonly Song[], demo: readonly Song[]): Song[] {
  const vistos = new Set(guardadas.map((s) => s.meta.id));
  return [...guardadas, ...demo.filter((s) => !vistos.has(s.meta.id))];
}

function abrirBase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const peticion = indexedDB.open(BASE, VERSION);
    peticion.onupgradeneeded = () => {
      const db = peticion.result;
      if (!db.objectStoreNames.contains(ALMACEN)) {
        db.createObjectStore(ALMACEN, { keyPath: "meta.id" });
      }
    };
    peticion.onsuccess = () => resolve(peticion.result);
    peticion.onerror = () => reject(peticion.error ?? new Error("no se pudo abrir"));
    // Safari en navegacion privada deja la peticion colgada en vez de fallar.
    peticion.onblocked = () => reject(new Error("bloqueada"));
  });
}

function pedir<T>(peticion: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    peticion.onsuccess = () => resolve(peticion.result);
    peticion.onerror = () => reject(peticion.error ?? new Error("fallo la peticion"));
  });
}

/**
 * Abre la biblioteca, o devuelve `null` si este navegador no la permite.
 *
 * Nunca lanza: sin almacen la app funciona igual, solo que lo importado dura
 * lo que dure la pestana. Se avisa en pantalla, pero no se impide tocar.
 */
export async function abrirBiblioteca(): Promise<Biblioteca | null> {
  if (typeof indexedDB === "undefined") return null;
  let db: IDBDatabase;
  try {
    db = await abrirBase();
  } catch {
    return null;
  }

  return {
    async todas() {
      try {
        const tx = db.transaction(ALMACEN, "readonly");
        const crudas = await pedir<unknown[]>(
          tx.objectStore(ALMACEN).getAll() as IDBRequest<unknown[]>,
        );
        const buenas: Song[] = [];
        for (const cruda of crudas) {
          const song = sanearCancion(cruda);
          if (song) buenas.push(song);
        }
        // La mas reciente primero: es la que se acaba de importar.
        return buenas.sort((a, b) => b.meta.createdAt.localeCompare(a.meta.createdAt));
      } catch {
        return [];
      }
    },

    async guardar(song) {
      const tx = db.transaction(ALMACEN, "readwrite");
      // `structuredClone` falla con lo que IndexedDB no sabe guardar, y lo
      // hace *antes* de abrir nada: asi el error es claro en vez de una
      // transaccion abortada a medias.
      await pedir(tx.objectStore(ALMACEN).put(structuredClone(song)));
    },

    async borrar(id) {
      const tx = db.transaction(ALMACEN, "readwrite");
      await pedir(tx.objectStore(ALMACEN).delete(id));
    },
  };
}
