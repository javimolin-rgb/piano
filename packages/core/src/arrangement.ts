/**
 * Niveles de arreglo.
 *
 * Un mismo tema se ofrece en facil, intermedio y original. No son tres
 * transcripciones distintas: son la misma, con notas apagadas. Cada nota lleva
 * un `minDifficulty` que dice a partir de que nivel aparece, asi que cambiar de
 * nivel es filtrar, no recargar. Eso permite subir la dificultad a mitad de una
 * seccion sin perder el sitio.
 *
 * Criterio de reduccion
 * ---------------------
 * Lo que se conserva siempre es lo que hace reconocible la pieza:
 *
 *   - Facil: la voz superior de la mano derecha (la melodia) y la nota mas
 *     grave de la izquierda (el bajo). Una nota por mano y evento.
 *   - Intermedio: ademas, una segunda voz por mano, eligiendo el intervalo mas
 *     informativo del acorde, que es la tercera (define mayor o menor) y, si no
 *     la hay, la septima.
 *   - Original: todo.
 *
 * Nunca se elimina un evento entero: si un evento solo tiene notas internas, se
 * conserva al menos una, porque un hueco ritmico desorienta mas que una nota de
 * mas.
 */

import { pitchClass } from "./pitch.js";
import { Difficulty, Hand, type Midi, type ScoreNote } from "./types.js";

/**
 * Asigna `minDifficulty` a cada nota.
 *
 * Opera sobre el array en sitio y lo devuelve, para encadenar en el pipeline.
 */
export function assignDifficultyLevels(notes: ScoreNote[]): ScoreNote[] {
  const byEventHand = new Map<string, ScoreNote[]>();
  for (const n of notes) {
    const key = `${n.eventIndex}:${n.hand}`;
    const list = byEventHand.get(key);
    if (list) list.push(n);
    else byEventHand.set(key, [n]);
  }

  for (const group of byEventHand.values()) {
    group.sort((a, b) => a.midi - b.midi);
    // Por defecto, todo es "solo en original".
    for (const n of group) n.minDifficulty = Difficulty.Original;

    const hand = group[0]!.hand;
    // La voz que define la linea: la mas aguda en la derecha, la mas grave en
    // la izquierda.
    const lead = hand === Hand.Right ? group[group.length - 1]! : group[0]!;
    lead.minDifficulty = Difficulty.Easy;

    if (group.length > 1) {
      const second = pickSecondVoice(group, lead);
      if (second && second.minDifficulty === Difficulty.Original) {
        second.minDifficulty = Difficulty.Intermediate;
      }
    }
  }

  return notes;
}

/**
 * Elige la segunda nota mas informativa de un acorde.
 *
 * Se prefiere la que aporta el intervalo que mas define la armonia respecto a
 * la nota principal: tercera (mayor o menor), luego septima, luego la mas
 * alejada en registro, que es la que mas cuerpo da.
 */
function pickSecondVoice(group: readonly ScoreNote[], lead: ScoreNote): ScoreNote | null {
  const others = group.filter((n) => n !== lead);
  if (others.length === 0) return null;

  const intervalRank = (n: ScoreNote): number => {
    const iv = Math.abs(pitchClass(n.midi) - pitchClass(lead.midi)) % 12;
    const folded = Math.min(iv, 12 - iv);
    if (folded === 3 || folded === 4) return 0; // tercera o sexta
    if (folded === 1 || folded === 2) return 2; // segunda o septima
    if (folded === 5) return 1; // cuarta o quinta
    return 3;
  };

  return [...others].sort((a, b) => {
    const r = intervalRank(a) - intervalRank(b);
    if (r !== 0) return r;
    return Math.abs(b.midi - lead.midi) - Math.abs(a.midi - lead.midi);
  })[0]!;
}

/**
 * Transpone una cancion por octavas para que quepa en un teclado corto.
 *
 * Devuelve el desplazamiento en octavas (no en semitonos: transponer por
 * semitonos cambiaria la tonalidad y por tanto la digitacion y las teclas
 * negras).
 */
export function octaveShiftToFit(
  lowest: Midi,
  highest: Midi,
  keyboardLowest: Midi,
  keyboardHighest: Midi,
): number {
  const needed = highest - lowest;
  if (needed > keyboardHighest - keyboardLowest) return 0; // no cabe de ninguna forma

  let shift = 0;
  while (lowest + shift * 12 < keyboardLowest) shift += 1;
  while (highest + shift * 12 > keyboardHighest) shift -= 1;
  return shift;
}
