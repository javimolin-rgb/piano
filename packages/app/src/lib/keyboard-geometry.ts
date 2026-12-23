/**
 * Geometria del teclado de piano.
 *
 * Vive en un solo sitio porque el piano roll y el teclado en pantalla tienen que
 * coincidir *exactamente*: la nota que cae por el carril del Fa# debe aterrizar
 * sobre la tecla del Fa#. Si cada componente calculase su propia disposicion, la
 * mas minima discrepancia se vería como notas que no encajan con su tecla, que
 * es justo el tipo de fallo que destruye la confianza en la app.
 *
 * El teclado no es una rejilla regular
 * ------------------------------------
 * Las 88 teclas no se reparten el ancho por igual. Las blancas (52) se reparten
 * todo el ancho, y las negras (36) se colocan *encima*, entre medias, con un
 * ancho menor. Por eso la posicion de una tecla no es `indice / 88`: hay que
 * contar cuantas blancas quedan por debajo.
 *
 * Y las negras no estan centradas entre sus vecinas. En un piano real el grupo
 * de dos (Do#, Re#) y el de tres (Fa#, Sol#, La#) estan desplazados para que
 * quede sitio a los dedos: el Do# tira hacia el Do y el Re# hacia el Re. Esos
 * desplazamientos estan medidos abajo y son lo que hace que un teclado dibujado
 * se parezca a uno de verdad en vez de a un acordeon.
 */

import { PIANO_HIGHEST_MIDI, PIANO_LOWEST_MIDI, type Midi } from "@anything-piano/core";

/** Clases de altura que son tecla negra. */
const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);

export function isBlack(midi: Midi): boolean {
  return BLACK_PITCH_CLASSES.has(((midi % 12) + 12) % 12);
}

/**
 * Desplazamiento de cada tecla negra respecto al punto medio entre sus vecinas
 * blancas, en fracciones del ancho de una blanca.
 *
 * Son los corrimientos de un piano acustico: dentro del grupo de dos, el Do#
 * tira hacia el Do y el Re# hacia el Re; dentro del de tres, el Fa# y el La#
 * tiran hacia fuera y el Sol# se queda centrado.
 */
const BLACK_OFFSETS: Record<number, number> = {
  1: -0.08, // Do#
  3: 0.08, // Re#
  6: -0.10, // Fa#
  8: 0.0, // Sol#
  10: 0.10, // La#
};

/** Cuantas teclas blancas hay por debajo de `midi`, sin contarla. */
export function whiteKeysBelow(midi: Midi): number {
  let count = 0;
  for (let m = PIANO_LOWEST_MIDI; m < midi; m += 1) {
    if (!isBlack(m)) count += 1;
  }
  return count;
}

export interface KeyRect {
  midi: Midi;
  black: boolean;
  /** Borde izquierdo, en fraccion [0,1] del ancho del rango dibujado. */
  x: number;
  /** Ancho, en la misma fraccion. */
  width: number;
}

export interface KeyboardLayout {
  keys: KeyRect[];
  whiteCount: number;
  /** Ancho de una tecla blanca, en fraccion del total. */
  whiteWidth: number;
  lowest: Midi;
  highest: Midi;
}

/**
 * Calcula la disposicion de un rango de teclas.
 *
 * El rango se recorta al piano y se *extiende a blancas* por los dos extremos:
 * un teclado que empieza en una negra se ve mal y deja la primera tecla sin la
 * blanca sobre la que se apoya.
 */
export function layoutKeyboard(lowest: Midi, highest: Midi): KeyboardLayout {
  let lo = Math.max(PIANO_LOWEST_MIDI, Math.min(lowest, PIANO_HIGHEST_MIDI));
  let hi = Math.min(PIANO_HIGHEST_MIDI, Math.max(highest, PIANO_LOWEST_MIDI));
  if (hi < lo) [lo, hi] = [hi, lo];
  while (lo > PIANO_LOWEST_MIDI && isBlack(lo)) lo -= 1;
  while (hi < PIANO_HIGHEST_MIDI && isBlack(hi)) hi += 1;

  let whiteCount = 0;
  for (let m = lo; m <= hi; m += 1) if (!isBlack(m)) whiteCount += 1;
  if (whiteCount === 0) whiteCount = 1;

  const whiteWidth = 1 / whiteCount;
  const blackWidth = whiteWidth * 0.62;
  const keys: KeyRect[] = [];
  let whiteIndex = 0;

  for (let midi = lo; midi <= hi; midi += 1) {
    if (isBlack(midi)) {
      // La negra se apoya en la frontera entre la blanca anterior y la
      // siguiente: ese punto es justo `whiteIndex * whiteWidth`, porque
      // `whiteIndex` ya cuenta las blancas que quedan por debajo.
      const boundary = whiteIndex * whiteWidth;
      const offset = (BLACK_OFFSETS[((midi % 12) + 12) % 12] ?? 0) * whiteWidth;
      keys.push({ midi, black: true, x: boundary - blackWidth / 2 + offset, width: blackWidth });
    } else {
      keys.push({ midi, black: false, x: whiteIndex * whiteWidth, width: whiteWidth });
      whiteIndex += 1;
    }
  }

  return { keys, whiteCount, whiteWidth, lowest: lo, highest: hi };
}

/**
 * Centro horizontal de una tecla, en fraccion [0,1].
 *
 * Es lo que usa el piano roll para situar el carril de cada nota, de modo que
 * una nota cae exactamente sobre su tecla.
 */
export function keyCenter(layout: KeyboardLayout, midi: Midi): number {
  const key = layout.keys.find((k) => k.midi === midi);
  if (key) return key.x + key.width / 2;
  // Fuera del rango dibujado: se proyecta al borde mas cercano para que la nota
  // entre por el lado correcto en vez de desaparecer.
  return midi < layout.lowest ? 0 : 1;
}
