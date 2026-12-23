/**
 * Estimacion de tonalidad por el metodo de Krumhansl y Schmuckler.
 *
 * Se construye el perfil de las doce clases de altura de la pieza -- cuanto
 * suena cada nota, ponderado por duracion -- y se correlaciona con los perfiles
 * de tonalidad mayor y menor que Krumhansl y Kessler obtuvieron
 * experimentalmente en 1982, en las doce transposiciones. Gana la correlacion
 * mas alta.
 *
 * Para que sirve
 * --------------
 * No es un adorno. La tonalidad decide como se escribe cada tecla negra: la
 * misma tecla es Fa# en Sol mayor y Solb en Reb mayor. Si la app etiqueta las
 * notas con el nombre equivocado, el estudiante aprende mal la pieza, y quien
 * lee partitura ve una contradiccion con lo que tiene delante.
 *
 * La ponderacion es por duracion, no por numero de ataques: en un
 * acompanamiento de corcheas repetidas la nota del bajo aparece muchas veces
 * pero define menos la tonalidad que una nota larga de la melodia.
 *
 * Es el mismo algoritmo que el del servicio de transcripcion, aqui para que la
 * app pueda importar una cancion sin servidor -- en una tableta no hay ninguno.
 */

/** Perfiles de Krumhansl y Kessler (1982), desde la tonica. */
export const MAJOR_PROFILE: readonly number[] = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
export const MINOR_PROFILE: readonly number[] = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

export interface KeyEstimate {
  /** Tonica, 0 = Do. */
  root: number;
  isMinor: boolean;
  /** 0..1: margen sobre la segunda hipotesis. */
  confidence: number;
}

/** Perfil de las doce clases de altura, ponderado por duracion. */
export function pitchClassProfile(
  notes: ReadonlyArray<{ midi: number; durationSec: number }>,
): number[] {
  const profile = new Array<number>(12).fill(0);
  for (const note of notes) {
    const pc = ((Math.round(note.midi) % 12) + 12) % 12;
    profile[pc] = profile[pc]! + Math.max(0, note.durationSec);
  }
  return profile;
}

/** Correlacion de Pearson entre dos perfiles. */
function correlation(a: readonly number[], b: readonly number[]): number {
  const n = a.length;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += a[i]!;
    meanB += b[i]!;
  }
  meanA /= n;
  meanB /= n;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i]! - meanA;
    const db = b[i]! - meanB;
    dot += da * db;
    normA += da * da;
    normB += db * db;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom <= 0 ? 0 : dot / denom;
}

export function estimateKey(
  notes: ReadonlyArray<{ midi: number; durationSec: number }>,
): KeyEstimate {
  const profile = pitchClassProfile(notes);
  if (profile.reduce((a, b) => a + b, 0) <= 0) {
    return { root: 0, isMinor: false, confidence: 0 };
  }

  let bestRoot = 0;
  let bestMinor = false;
  let best = -2;
  let second = -2;

  for (let root = 0; root < 12; root++) {
    const rotated = profile.slice(root).concat(profile.slice(0, root));
    for (const [isMinor, reference] of [
      [false, MAJOR_PROFILE],
      [true, MINOR_PROFILE],
    ] as const) {
      const score = correlation(rotated, reference);
      if (score > best) {
        second = best;
        best = score;
        bestRoot = root;
        bestMinor = isMinor;
      } else if (score > second) {
        second = score;
      }
    }
  }

  // La confianza es el margen sobre la segunda hipotesis: una pieza modulante o
  // cromatica deja varias tonalidades casi empatadas, y conviene que quien la
  // use lo sepa para no afirmar una enarmonia dudosa.
  const margin = Math.max(0, best - second);
  return { root: bestRoot, isMinor: bestMinor, confidence: Math.min(1, margin * 4) };
}
