/**
 * Cuantizacion ritmica.
 *
 * El modelo de transcripcion devuelve tiempos continuos en segundos. Para
 * dibujar un piano roll legible y para que el modo espera tenga sentido musical
 * hay que llevar esos tiempos a una rejilla de compases.
 *
 * Rejilla
 * -------
 * Con tempo T (negras por minuto) y desfase d (segundos hasta el primer tiempo
 * fuerte), la posicion en negras de un instante t es
 *
 *     b(t) = (t - d) * T / 60
 *
 * La cuantizacion lleva b a la subdivision mas cercana. La subdivision se
 * expresa como fraccion de negra: 1/4 = semicorchea, 1/3 = tresillo de
 * corchea, 1/6 = tresillo de semicorchea.
 *
 * Por que no se cuantiza a ciegas
 * -------------------------------
 * Forzar todo a la rejilla destruye lo que hace reconocible a una grabacion
 * real: el swing, el rubato y los acordes arpegiados. Por eso la cuantizacion
 * es blanda: cada nota se mueve solo una fraccion del camino hacia la rejilla,
 * y solo si ya estaba cerca. Una nota que cae a mitad de camino entre dos
 * subdivisiones se deja donde esta, porque moverla seria inventarse el ritmo.
 */

import type { Beats, RawNote, Seconds } from "./types.js";

/** Subdivisiones candidatas, en fracciones de negra. */
export const SUBDIVISIONS = {
  quarter: 1,
  eighth: 1 / 2,
  tripletEighth: 1 / 3,
  sixteenth: 1 / 4,
  tripletSixteenth: 1 / 6,
  thirtySecond: 1 / 8,
} as const;

export interface QuantizeOptions {
  /** Subdivision mas fina a la que se permite ajustar, en fracciones de negra. */
  grid: number;
  /**
   * Fuerza del ajuste en [0,1]. 1 = pegar a la rejilla, 0 = no tocar nada.
   * 0.85 conserva algo de sensacion humana sin que el piano roll tiemble.
   */
  strength: number;
  /**
   * Distancia maxima a la rejilla, en fracciones de subdivision, para que la
   * nota se considere "cerca". Mas alla se deja intacta.
   */
  tolerance: number;
  /** Duracion minima de nota, en negras, tras cuantizar. */
  minDurationBeats: Beats;
}

export const DEFAULT_QUANTIZE_OPTIONS: QuantizeOptions = {
  grid: SUBDIVISIONS.sixteenth,
  strength: 0.85,
  tolerance: 0.5,
  minDurationBeats: 1 / 8,
};

/** Convierte segundos a negras segun el tempo y el desfase del primer tiempo. */
export function secondsToBeats(t: Seconds, tempoBpm: number, downbeatOffsetSec: Seconds): Beats {
  return ((t - downbeatOffsetSec) * tempoBpm) / 60;
}

/** Convierte negras a segundos. */
export function beatsToSeconds(b: Beats, tempoBpm: number, downbeatOffsetSec: Seconds): Seconds {
  return downbeatOffsetSec + (b * 60) / tempoBpm;
}

/** Ajusta un valor en negras a la rejilla, de forma blanda. */
export function snapBeats(
  beats: Beats,
  options: QuantizeOptions = DEFAULT_QUANTIZE_OPTIONS,
): Beats {
  const { grid, strength, tolerance } = options;
  const target = Math.round(beats / grid) * grid;
  const distanceInCells = Math.abs(beats - target) / grid;
  if (distanceInCells > tolerance) return beats;
  return beats + (target - beats) * strength;
}

/**
 * Elige la subdivision que mejor explica los ataques.
 *
 * Para cada candidata se mide el error cuadratico medio de los ataques respecto
 * a su rejilla y se penaliza la finura: una rejilla de fusas explica cualquier
 * cosa, asi que sin penalizacion siempre ganaria la mas fina y la cuantizacion
 * no haria nada. La penalizacion es proporcional a la raiz del numero de
 * celdas por negra, un compromiso entre ajuste y parsimonia.
 */
export function inferGrid(
  onsetBeats: readonly Beats[],
  candidates: readonly number[] = Object.values(SUBDIVISIONS),
): number {
  if (onsetBeats.length === 0) return DEFAULT_QUANTIZE_OPTIONS.grid;

  let bestGrid = DEFAULT_QUANTIZE_OPTIONS.grid;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const grid of candidates) {
    let sumSq = 0;
    for (const b of onsetBeats) {
      const err = (b - Math.round(b / grid) * grid) / grid;
      sumSq += err * err;
    }
    const rmse = Math.sqrt(sumSq / onsetBeats.length);
    const complexityPenalty = Math.sqrt(1 / grid) * 0.08;
    const score = rmse + complexityPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestGrid = grid;
    }
  }
  return bestGrid;
}

/**
 * Estima tempo y desfase del primer tiempo a partir de los ataques.
 *
 * Se recorre una rejilla de tempos y, para cada uno, se busca la fase que
 * maximiza la energia de los ataques sobre los tiempos. Es el mismo principio
 * que un banco de resonadores de comb: el tempo correcto es aquel en el que los
 * ataques se alinean con los pulsos.
 *
 * La puntuacion de cada ataque se pondera por su confianza, de modo que un
 * ataque dudoso no arrastra la estimacion.
 */
export function estimateTempo(
  notes: readonly RawNote[],
  options: { minBpm?: number; maxBpm?: number; stepBpm?: number } = {},
): { tempoBpm: number; downbeatOffsetSec: Seconds; strength: number } {
  const { minBpm = 50, maxBpm = 200, stepBpm = 0.5 } = options;
  if (notes.length < 2) {
    return { tempoBpm: 120, downbeatOffsetSec: notes[0]?.onsetSec ?? 0, strength: 0 };
  }

  const onsets = [...notes].sort((a, b) => a.onsetSec - b.onsetSec);
  const first = onsets[0]!.onsetSec;
  const last = onsets[onsets.length - 1]!.onsetSec;
  const span = Math.max(1e-6, last - first);

  let best = { tempoBpm: 120, downbeatOffsetSec: first, strength: -1 };

  for (let bpm = minBpm; bpm <= maxBpm; bpm += stepBpm) {
    const beatSec = 60 / bpm;
    // Se prueban 24 fases por pulso: suficiente para ~20 ms de resolucion a
    // tempos normales, y barato.
    const phases = 24;
    for (let p = 0; p < phases; p++) {
      const phase = (p / phases) * beatSec;
      let score = 0;
      for (const n of onsets) {
        const rel = (n.onsetSec - first - phase) / beatSec;
        const err = Math.abs(rel - Math.round(rel));
        // Kernel triangular: 1 justo sobre el pulso, 0 a medio pulso.
        score += n.confidence * Math.max(0, 1 - 2 * err);
      }
      // Normaliza por numero de pulsos, para no favorecer tempos rapidos (que
      // tienen mas pulsos donde caer).
      const beats = span / beatSec;
      const normalized = score / Math.max(1, beats);
      if (normalized > best.strength) {
        best = { tempoBpm: bpm, downbeatOffsetSec: first + phase, strength: normalized };
      }
    }
  }

  return best;
}
