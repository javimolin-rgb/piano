/**
 * Progreso por seccion, guardado en el dispositivo.
 *
 * Una pieza no se aprende de una sentada: se practica una frase hoy y la
 * siguiente manana. Sin guardar nada, cada vez que se abre la app hay que
 * acordarse de por donde se iba, y la pantalla de secciones no puede decir
 * cual es la siguiente -- que es justo lo que la hace util.
 *
 * Se guarda **cuantas repeticiones** lleva hecha cada seccion, no un "hecha"
 * de si o no. Asi la misma cifra sirve para pintar media barra cuando se
 * dejaron dos de tres, y para decidir cual toca ahora.
 *
 * El almacen se pasa como parametro en vez de tomar `localStorage` a secas:
 * asi se puede probar, y asi un navegador que lo tenga bloqueado -- Safari en
 * navegacion privada lanza al escribir -- no tumba la aplicacion entera.
 */

/** Repeticiones hechas, por indice de seccion. */
export type ProgresoDeCancion = Readonly<Record<number, number>>;

/** La parte de `localStorage` que hace falta aqui. */
export interface Almacen {
  getItem(clave: string): string | null;
  setItem(clave: string, valor: string): void;
}

const PREFIJO = "anything-piano:progreso:";

/** Repeticiones que hay que hacer para dar una seccion por aprendida. */
export const REPETICIONES_POR_SECCION = 3;

function clave(songId: string): string {
  return PREFIJO + songId;
}

/**
 * Lee el progreso de una cancion. Devuelve un objeto vacio ante cualquier
 * problema: un progreso perdido es una molestia, pero una pantalla que no
 * abre porque el almacen tiene basura es un fallo.
 */
export function leerProgreso(songId: string, almacen: Almacen | null): ProgresoDeCancion {
  if (!almacen) return {};
  let crudo: string | null;
  try {
    crudo = almacen.getItem(clave(songId));
  } catch {
    return {};
  }
  if (!crudo) return {};
  try {
    const datos: unknown = JSON.parse(crudo);
    if (typeof datos !== "object" || datos === null || Array.isArray(datos)) return {};
    const limpio: Record<number, number> = {};
    for (const [k, v] of Object.entries(datos as Record<string, unknown>)) {
      const indice = Number(k);
      if (!Number.isInteger(indice) || indice < 0) continue;
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) continue;
      limpio[indice] = Math.floor(v);
    }
    return limpio;
  } catch {
    return {};
  }
}

/**
 * Apunta las repeticiones de una seccion y devuelve el progreso resultante.
 *
 * Nunca baja la cifra: volver a una seccion ya aprendida y dejarla a medias no
 * desaprende lo de antes.
 *
 * Devuelve el progreso **nuevo** aunque no haya podido guardarlo. Sin almacen
 * lo que se pierde es la memoria entre visitas, no la cuenta de la sesion que
 * se esta tocando ahora mismo.
 */
export function guardarRepeticiones(
  songId: string,
  seccion: number,
  hechas: number,
  almacen: Almacen | null,
): ProgresoDeCancion {
  const antes = leerProgreso(songId, almacen);
  const previas = antes[seccion] ?? 0;
  if (hechas <= previas) return antes;
  const despues = { ...antes, [seccion]: hechas };
  try {
    almacen?.setItem(clave(songId), JSON.stringify(despues));
  } catch {
    // Un almacen lleno o bloqueado no impide seguir tocando: se pierde el
    // apunte, no la sesion.
  }
  return despues;
}

/** True si la seccion llego al numero de repeticiones pedido. */
export function seccionAprendida(
  progreso: ProgresoDeCancion,
  seccion: number,
  objetivo = REPETICIONES_POR_SECCION,
): boolean {
  return (progreso[seccion] ?? 0) >= objetivo;
}

/**
 * Cual toca ahora: la primera sin terminar.
 *
 * Si estan todas, devuelve `null` -- la cancion esta aprendida y lo que toca
 * es tocarla entera, no repetir una parte.
 */
export function seccionSiguiente(
  progreso: ProgresoDeCancion,
  totalSecciones: number,
  objetivo = REPETICIONES_POR_SECCION,
): number | null {
  for (let i = 0; i < totalSecciones; i += 1) {
    if (!seccionAprendida(progreso, i, objetivo)) return i;
  }
  return null;
}

/** Fraccion aprendida de la cancion, de 0 a 1, para la tarjeta de biblioteca. */
export function fraccionAprendida(
  progreso: ProgresoDeCancion,
  totalSecciones: number,
  objetivo = REPETICIONES_POR_SECCION,
): number {
  if (totalSecciones <= 0) return 0;
  let suma = 0;
  for (let i = 0; i < totalSecciones; i += 1) {
    suma += Math.min(objetivo, progreso[i] ?? 0) / objetivo;
  }
  return suma / totalSecciones;
}
