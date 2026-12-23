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

  let totalStrength = 0;
  for (const n of onsets) totalStrength += Math.max(0, n.confidence);
  if (totalStrength <= 0) {
    return { tempoBpm: 120, downbeatOffsetSec: first, strength: 0 };
  }

  let best = { tempoBpm: 120, downbeatOffsetSec: first, strength: -1 };

  for (let bpm = minBpm; bpm <= maxBpm; bpm += stepBpm) {
    const beatSec = 60 / bpm;
    const preference = tempoPreference(bpm);
    // Se prueban 24 fases por pulso: suficiente para ~20 ms de resolucion a
    // tempos normales, y barato.
    const phases = 24;
    for (let p = 0; p < phases; p++) {
      const phase = (p / phases) * beatSec;
      let alignment = 0;
      for (const n of onsets) {
        const rel = (n.onsetSec - first - phase) / beatSec;
        const err = Math.abs(rel - Math.round(rel));
        // Kernel triangular: 1 justo sobre el pulso, 0 a un tercio de pulso.
        alignment += Math.max(0, n.confidence) * Math.max(0, 1 - KERNEL_SHARPNESS * err);
      }
      // Normalizado por la fuerza total de los ataques, no por el numero de
      // pulsos. Dividir por el numero de pulsos parecia lo natural -- evita
      // premiar a un tempo rapido solo por tener mas sitios donde acertar --
      // pero se pasa de largo y premia a los lentos: un tempo lento tiene pocos
      // pulsos, asi que el cociente crece aunque la mayoria de los ataques
      // caigan fuera. Medido: con ataques cada 0,5 s -- 120 bpm de libro --
      // elegia 51,5; con ataques cada 0,25, elegia 50; con una figuracion de
      // negras y corcheas a 100, elegia 50. Es decir, se iba al minimo del
      // rango practicamente siempre, y la rejilla de compases de toda cancion
      // importada salia mal.
      //
      // Dividiendo por la fuerza total, la puntuacion pasa a ser "que fraccion
      // de la energia de ataque cae sobre un pulso", que no favorece a ningun
      // lado: vale 1 para el tempo mas rapido que explica todos los ataques, y
      // de frenar esa carrera hacia arriba se ocupa la ventana de preferencia.
      const score = (alignment / totalStrength) * preference;
      if (score > best.strength) {
        best = { tempoBpm: bpm, downbeatOffsetSec: first + phase, strength: score };
      }
    }
  }

  best.strength = Math.min(1, Math.max(0, best.strength));
  return best;
}

/**
 * Nitidez del kernel de alineacion: credito nulo a `1 / KERNEL_SHARPNESS`
 * pulsos del pulso, es decir a un tercio de pulso.
 */
const KERNEL_SHARPNESS = 3.0;

/** Centro de la ventana de preferencia perceptiva. */
const PREFERRED_TEMPO_BPM = 110.0;

/**
 * Anchura de esa ventana, en octavas metricas.
 *
 * Barrido sobre ocho figuraciones de tempo conocido: de 0,4 a 0,7 aciertan
 * siete de ocho; de 0,8 en adelante, seis, porque una corriente de corcheas a
 * 100 se lee como negras a 200 -- todos los ataques caen en el pulso, asi que
 * la alineacion es el doble y la preferencia ya no la compensa. Se toma el
 * extremo ancho de esa meseta: estrechar mas no gana nada y empuja hacia 110
 * las piezas que de verdad van muy rapidas o muy lentas.
 *
 * El caso que falla en toda la meseta son ataques cada segundo, que salen como
 * 120 en vez de 60. No es un fallo: blancas a 120 y negras a 60 son la misma
 * musica, y sin acentos ni armonia no hay nada que distinga una de otra.
 */
const PREFERENCE_WIDTH_OCTAVES = 0.7;

/**
 * Ventana de preferencia perceptiva, gaussiana en escala logaritmica.
 *
 * Hace falta porque la alineacion sola no distingue un tempo de sus multiplos:
 * si los ataques caen sobre los pulsos de 120, caen tambien sobre los de 240 y
 * los de 60. Lo que rompe el empate es que el oido no oye igual de probables
 * todos los tempos, y la ambiguedad es multiplicativa: 60 y 120 estan tan cerca
 * entre si, perceptivamente, como 120 y 240. De ahi que se mida en octavas
 * metricas y no en bpm.
 */
function tempoPreference(bpm: number): number {
  const octaves = Math.log2(bpm / PREFERRED_TEMPO_BPM);
  return Math.exp(-0.5 * (octaves / PREFERENCE_WIDTH_OCTAVES) ** 2);
}
