/**
 * Etiquetado de acordes.
 *
 * La app muestra el cifrado sobre el piano roll ("Am7", "F/A"). El
 * reconocimiento es por plantillas: se compara el conjunto de clases de altura
 * del evento con las de cada acorde candidato en las doce transposiciones, y se
 * elige el que mejor encaja.
 *
 * La puntuacion premia cubrir las notas de la plantilla y castiga las notas
 * sobrantes, con los candidatos ordenados de simple a complejo para que un
 * triada no se etiquete como una novena solo porque el bajo duplicaba la septima.
 */

import { pitchClass } from "./pitch.js";
import type { Midi } from "./types.js";

/** Plantillas, como intervalos en semitonos desde la fundamental. */
const CHORD_TEMPLATES: Array<{ suffix: string; intervals: number[] }> = [
  { suffix: "", intervals: [0, 4, 7] },
  { suffix: "m", intervals: [0, 3, 7] },
  { suffix: "dim", intervals: [0, 3, 6] },
  { suffix: "aug", intervals: [0, 4, 8] },
  { suffix: "sus4", intervals: [0, 5, 7] },
  { suffix: "sus2", intervals: [0, 2, 7] },
  { suffix: "6", intervals: [0, 4, 7, 9] },
  { suffix: "m6", intervals: [0, 3, 7, 9] },
  { suffix: "7", intervals: [0, 4, 7, 10] },
  { suffix: "maj7", intervals: [0, 4, 7, 11] },
  { suffix: "m7", intervals: [0, 3, 7, 10] },
  { suffix: "m7b5", intervals: [0, 3, 6, 10] },
  { suffix: "dim7", intervals: [0, 3, 6, 9] },
  { suffix: "9", intervals: [0, 4, 7, 10, 2] },
  { suffix: "maj9", intervals: [0, 4, 7, 11, 2] },
  { suffix: "m9", intervals: [0, 3, 7, 10, 2] },
];

const ROOT_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

/**
 * Etiqueta un conjunto de notas simultaneas.
 *
 * @returns el cifrado, o undefined si el conjunto no se parece a ningun acorde
 *          (dos notas sueltas, por ejemplo, no se etiquetan).
 */
export function labelChord(midis: readonly Midi[]): string | undefined {
  if (midis.length < 3) return undefined;
  const present = new Set(midis.map(pitchClass));
  if (present.size < 3) return undefined;

  const bass = pitchClass([...midis].sort((a, b) => a - b)[0]!);

  let best: { label: string; score: number } | null = null;

  for (let root = 0; root < 12; root++) {
    for (let ti = 0; ti < CHORD_TEMPLATES.length; ti++) {
      const tpl = CHORD_TEMPLATES[ti]!;
      const expected = new Set(tpl.intervals.map((iv) => (root + iv) % 12));

      let covered = 0;
      for (const e of expected) if (present.has(e)) covered += 1;
      // Se exige la fundamental y al menos la tercera o la quinta.
      if (!present.has(root)) continue;
      if (covered < 3) continue;

      const missing = expected.size - covered;
      const extra = [...present].filter((p) => !expected.has(p)).length;
      // Complejidad: las plantillas mas largas pagan un peaje, para que gane la
      // explicacion mas simple que cubra lo que suena.
      const complexity = ti * 0.02;
      // El bajo decide entre lecturas enarmonicamente identicas. La-Do-Mi-Sol
      // tiene exactamente las mismas clases de altura que Do-Mi-Sol-La, asi que
      // ninguna cantidad de cobertura las distingue: lo que las distingue es que
      // la fundamental este en el bajo. Con La abajo es Am7; con Do abajo, C6.
      const rootInBass = bass === root ? 1.0 : 0;
      const score = covered - 1.5 * missing - 1.2 * extra - complexity + rootInBass;

      if (!best || score > best.score) {
        const slash = bass !== root && present.has(bass) ? `/${ROOT_NAMES[bass]}` : "";
        best = { label: `${ROOT_NAMES[root]}${tpl.suffix}${slash}`, score };
      }
    }
  }

  return best && best.score > 0 ? best.label : undefined;
}
