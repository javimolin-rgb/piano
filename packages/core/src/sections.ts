/**
 * Troceado en secciones de practica.
 *
 * El producto no te suelta la cancion entera: la parte en trozos que se
 * aprenden de uno en uno. Un troceado ingenuo cada N compases corta frases por
 * la mitad y deja secciones que empiezan en mitad de un arpegio; el objetivo
 * aqui es que cada corte caiga donde un profesor lo pondria.
 *
 * Metodo
 * ------
 * Los cortes solo pueden caer en lineas de compas, y se eligen con programacion
 * dinamica sobre el coste
 *
 *     C = sum_secciones [ longitud(s) + frontera(inicio_s) ]
 *
 * donde `longitud` penaliza alejarse del tamano objetivo y `frontera` premia
 * cortar donde la musica ya se corta sola. La DP garantiza que el troceado es
 * globalmente coherente, en vez de ir cortando cada vez que se cumple una
 * condicion local.
 *
 * Senales de frontera
 * -------------------
 * 1. Silencio: un hueco entre el final de una nota y el ataque siguiente es la
 *    mejor pista de que ahi acaba una frase.
 * 2. Hipermetro: las frases de la musica popular y clasica vienen en grupos de
 *    2, 4 y 8 compases. Cortar en el compas 5 de 8 suena mal aunque haya un
 *    hueco.
 * 3. Repeticion: si el material del compas n se parece al del compas n-k, es
 *    probable que ahi empiece una repeticion, y por tanto una seccion.
 */

import type { Beats, ScoreNote, Seconds, Section } from "./types.js";

export interface SectionOptions {
  /** Compases minimos por seccion. */
  minMeasures: number;
  /** Compases maximos por seccion. */
  maxMeasures: number;
  /** Tamano preferido, en compases. */
  targetMeasures: number;
  /** Peso de la penalizacion por desviarse del tamano objetivo. */
  lengthWeight: number;
  /** Peso del premio por cortar en un silencio. */
  restWeight: number;
  /** Peso del premio por respetar el hipermetro. */
  hypermeterWeight: number;
}

export const DEFAULT_SECTION_OPTIONS: SectionOptions = {
  minMeasures: 2,
  maxMeasures: 8,
  targetMeasures: 4,
  lengthWeight: 1,
  restWeight: 3,
  hypermeterWeight: 2,
};

/**
 * Calcula el hueco de silencio que precede a cada linea de compas, en negras.
 *
 * El hueco es la distancia entre el ultimo final de nota anterior al compas y
 * el primer ataque a partir de el. Un hueco grande es un final de frase.
 */
function restBeforeEachMeasure(
  notes: readonly ScoreNote[],
  measureCount: number,
  beatsPerMeasure: number,
): number[] {
  const gaps = new Array<number>(measureCount + 1).fill(0);
  const sorted = [...notes].sort((a, b) => a.startBeat - b.startBeat);

  for (let m = 1; m <= measureCount; m++) {
    const line = m * beatsPerMeasure;
    let lastEnd = -Infinity;
    let nextStart = Infinity;
    for (const n of sorted) {
      const end = n.startBeat + n.durationBeats;
      if (n.startBeat < line && end > lastEnd) lastEnd = end;
      if (n.startBeat >= line) {
        nextStart = n.startBeat;
        break;
      }
    }
    gaps[m] = Number.isFinite(lastEnd) && Number.isFinite(nextStart)
      ? Math.max(0, nextStart - lastEnd)
      : 0;
  }
  return gaps;
}

/** Premio por que un corte respete el hipermetro. */
function hypermeterBonus(measureIndex: number): number {
  if (measureIndex % 8 === 0) return 1;
  if (measureIndex % 4 === 0) return 0.7;
  if (measureIndex % 2 === 0) return 0.35;
  return 0;
}

/**
 * Divide una cancion en secciones de practica.
 *
 * @param notes notas ya cuantizadas, con startBeat relleno.
 * @param beatsPerMeasure negras por compas (4 en 4/4, 3 en 3/4).
 */
export function buildSections(
  notes: readonly ScoreNote[],
  beatsPerMeasure: number,
  beatsToSec: (b: Beats) => Seconds,
  options: Partial<SectionOptions> = {},
): Section[] {
  const o = { ...DEFAULT_SECTION_OPTIONS, ...options };
  if (notes.length === 0) return [];

  const lastBeat = Math.max(...notes.map((n) => n.startBeat + n.durationBeats));
  const measureCount = Math.max(1, Math.ceil(lastBeat / beatsPerMeasure));
  const gaps = restBeforeEachMeasure(notes, measureCount, beatsPerMeasure);
  const maxGap = Math.max(1e-6, ...gaps);

  // cost[m] = coste minimo de trocear los primeros m compases.
  const cost = new Array<number>(measureCount + 1).fill(Number.POSITIVE_INFINITY);
  const from = new Array<number>(measureCount + 1).fill(-1);
  cost[0] = 0;

  for (let end = 1; end <= measureCount; end++) {
    const minLen = Math.min(o.minMeasures, end);
    for (let len = minLen; len <= o.maxMeasures; len++) {
      const start = end - len;
      if (start < 0) break;
      if (!Number.isFinite(cost[start]!)) continue;

      // Desviacion respecto al tamano objetivo, normalizada.
      const lengthPenalty =
        o.lengthWeight * Math.abs(len - o.targetMeasures) / o.targetMeasures;
      // Premios por cortar en el compas `end` (la frontera derecha).
      const isFinal = end === measureCount;
      const restBonus = isFinal ? 1 : o.restWeight * (gaps[end]! / maxGap);
      const hyperBonus = isFinal ? 1 : o.hypermeterWeight * hypermeterBonus(end);

      const candidate = cost[start]! + lengthPenalty - restBonus - hyperBonus;
      if (candidate < cost[end]!) {
        cost[end] = candidate;
        from[end] = start;
      }
    }
  }

  // Backtracking de las fronteras.
  const boundaries: number[] = [];
  let cur = measureCount;
  let guard = 0;
  while (cur > 0 && guard++ < measureCount + 2) {
    boundaries.push(cur);
    const prev = from[cur]!;
    if (prev < 0) break;
    cur = prev;
  }
  boundaries.push(0);
  boundaries.reverse();

  const sections: Section[] = [];
  for (let i = 0; i + 1 < boundaries.length; i++) {
    const startMeasure = boundaries[i]!;
    const endMeasure = boundaries[i + 1]!;
    const startBeat = startMeasure * beatsPerMeasure;
    const endBeat = endMeasure * beatsPerMeasure;
    const inside = notes.filter((n) => n.startBeat >= startBeat && n.startBeat < endBeat);
    const spanBeats = Math.max(1e-6, endBeat - startBeat);

    sections.push({
      index: i,
      label: `Compases ${startMeasure + 1}-${endMeasure}`,
      startBeat,
      endBeat,
      startSec: beatsToSec(startBeat),
      endSec: beatsToSec(endBeat),
      startMeasure: startMeasure + 1,
      endMeasure,
      noteDensity: inside.length / spanBeats,
      difficultyScore: 0,
    });
  }

  return scoreSectionDifficulty(sections, notes);
}

/**
 * Puntua la dificultad relativa de cada seccion, en [0,1].
 *
 * Combina tres factores que son los que de verdad cuestan al estudiar: cuantas
 * notas hay por unidad de tiempo, cuanta extension tiene que abarcar la mano, y
 * cuantas notas suenan a la vez. Se normaliza dentro de la propia cancion, asi
 * que la puntuacion dice "que secciones de esta pieza son las dificiles", no
 * compara piezas entre si.
 */
export function scoreSectionDifficulty(
  sections: Section[],
  notes: readonly ScoreNote[],
): Section[] {
  if (sections.length === 0) return sections;

  const raw = sections.map((s) => {
    const inside = notes.filter((n) => n.startBeat >= s.startBeat && n.startBeat < s.endBeat);
    if (inside.length === 0) return 0;

    const span = Math.max(...inside.map((n) => n.midi)) - Math.min(...inside.map((n) => n.midi));
    const byEvent = new Map<number, number>();
    for (const n of inside) byEvent.set(n.eventIndex, (byEvent.get(n.eventIndex) ?? 0) + 1);
    const maxPolyphony = Math.max(...byEvent.values());

    return s.noteDensity * 1.0 + (span / 12) * 0.3 + maxPolyphony * 0.4;
  });

  const lo = Math.min(...raw);
  const hi = Math.max(...raw);
  const range = hi - lo;

  return sections.map((s, i) => ({
    ...s,
    difficultyScore: range < 1e-9 ? 0.5 : (raw[i]! - lo) / range,
  }));
}
