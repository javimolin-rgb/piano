/**
 * Busqueda de la digitacion optima.
 *
 * El modelo de Parncutt puntua una digitacion dada; aqui se busca la de menor
 * puntuacion. Como sus reglas abarcan hasta tres notas consecutivas, hace falta
 * programacion dinamica de segundo orden:
 *
 *     estado_t = (asignacion_{t-1}, asignacion_t)
 *
 * y la transicion a estado_{t+1} = (asignacion_t, asignacion_{t+1}) anade el
 * coste de la terna (t-1, t, t+1). El numero de estados es acotado: un evento
 * de m notas simultaneas tiene a lo sumo C(5, m) <= 10 asignaciones validas.
 *
 * Extension a polifonia
 * ---------------------
 * El articulo solo trata fragmentos monofonicos. Para acordes se anaden dos
 * supuestos, documentados porque no son del articulo:
 *
 * 1. Dentro de un acorde, los dedos se asignan de forma monotona respecto a la
 *    altura: en la mano derecha, nota mas aguda -> dedo mas alto; en la
 *    izquierda, al reves. Cruzar dedos dentro de un mismo acorde es
 *    practicamente inviable, asi que se descarta.
 * 2. El coste interno del acorde es la suma de las reglas de apertura entre
 *    dedos adyacentes, y el coste de transicion entre dos eventos es la media
 *    de la voz grave y la voz aguda. Para eventos de una sola nota ambas voces
 *    coinciden, de modo que la formula se reduce exactamente al caso
 *    monofonico del articulo.
 */

import {
  PARNCUTT_WEIGHTS,
  noteContextCost,
  pairContextCost,
  positionChangeCost,
  spanCost,
  type FingeringWeights,
} from "./fingering.js";
import { Hand, type Finger, type Midi } from "./types.js";

const ALL_FINGERS: Finger[] = [1, 2, 3, 4, 5];

/** Un grupo de notas simultaneas de una misma mano. */
export interface FingeringEvent {
  /** Alturas ordenadas de grave a agudo. */
  pitches: Midi[];
}

/**
 * Asignaciones de dedos validas para un acorde de `size` notas, en orden de
 * grave a agudo.
 *
 * Mano derecha: los dedos crecen con la altura (1 en la nota mas grave).
 * Mano izquierda: los dedos decrecen con la altura (5 en la mas grave, porque
 * el menique de la izquierda cae hacia los graves).
 */
export function fingerCandidates(hand: Hand, size: number): Finger[][] {
  if (size <= 0) return [[]];
  if (size > 5) return [];
  const out: Finger[][] = [];
  const build = (start: number, acc: Finger[]) => {
    if (acc.length === size) {
      out.push(hand === Hand.Right ? [...acc] : [...acc].reverse());
      return;
    }
    for (let i = start; i < ALL_FINGERS.length; i++) {
      acc.push(ALL_FINGERS[i]!);
      build(i + 1, acc);
      acc.pop();
    }
  };
  build(0, []);
  return out;
}

/**
 * Coste interno de un acorde: reglas de apertura entre dedos adyacentes, mas la
 * regla del dedo debil por cada dedo empleado, mas la regularidad del reparto.
 */
function chordInternalCost(
  hand: Hand,
  pitches: readonly Midi[],
  fingers: readonly Finger[],
  w: FingeringWeights,
): number {
  let total = 0;
  for (let i = 0; i + 1 < pitches.length; i++) {
    total += spanCost(hand, fingers[i]!, fingers[i + 1]!, pitches[i + 1]! - pitches[i]!);
    if (!Number.isFinite(total)) return Number.POSITIVE_INFINITY;
  }
  // Regla 6 por cada dedo empleado. En un acorde todos los dedos estan abajo a
  // la vez, asi que cada 4 o 5 cuenta, no solo el de la voz principal.
  for (const f of fingers) {
    if (f === 4 || f === 5) total += w.weakFinger;
  }
  total += chordEvennessCost(pitches, fingers);
  return total;
}

/**
 * Regularidad del reparto en un acorde. Extension propia, no del articulo.
 *
 * Por que hace falta: el modelo de Parncutt describe fragmentos melodicos, en
 * los que la mano se desplaza de una nota a la siguiente. En un acorde todos los
 * dedos bajan a la vez, y entonces aparece una restriccion que el modelo
 * melodico no ve. Para un Do mayor en estado fundamental (Do-Mi-Sol), tanto
 * 1-3-5 como 1-2-4 caen dentro de las bandas relajadas de la tabla y empatan a
 * cero puntos; sin embargo todo metodo de piano ensena 1-3-5.
 *
 * La diferencia es la uniformidad. Si se mide cuantos semitonos de teclado
 * corresponden a cada "salto de dedo",
 *
 *     r_i = (altura_{i+1} - altura_i) / (dedo_{i+1} - dedo_i)
 *
 * 1-3-5 sobre Do-Mi-Sol da r = (2.0, 1.5) y 1-2-4 da r = (4.0, 1.5). El segundo
 * estira el hueco pulgar-indice al doble de lo que estira indice-anular, y es
 * esa asimetria la que retuerce la mano. El coste es la desviacion media
 * absoluta de r respecto a su media, de modo que un reparto proporcionado sale
 * gratis y uno torcido paga.
 *
 * Con dos notas solo hay un r, la desviacion es cero y el termino desaparece:
 * los intervalos dobles quedan exactamente como los deja el articulo.
 */
function chordEvennessCost(pitches: readonly Midi[], fingers: readonly Finger[]): number {
  if (pitches.length < 3) return 0;
  const ratios: number[] = [];
  for (let i = 0; i + 1 < pitches.length; i++) {
    const dFinger = Math.abs(fingers[i + 1]! - fingers[i]!);
    if (dFinger === 0) continue;
    ratios.push(Math.abs(pitches[i + 1]! - pitches[i]!) / dFinger);
  }
  if (ratios.length < 2) return 0;
  const mean = ratios.reduce((s, r) => s + r, 0) / ratios.length;
  return ratios.reduce((s, r) => s + Math.abs(r - mean), 0);
}

/** Voz grave y voz aguda de un evento. */
function voices(ev: FingeringEvent, fingers: readonly Finger[]) {
  const last = ev.pitches.length - 1;
  return {
    low: { pitch: ev.pitches[0]!, finger: fingers[0]! },
    high: { pitch: ev.pitches[last]!, finger: fingers[last]! },
  };
}

/** La voz que lleva la linea: la aguda en la derecha, la grave en la izquierda. */
function principalVoice(hand: Hand, ev: FingeringEvent, fingers: readonly Finger[]) {
  const v = voices(ev, fingers);
  return hand === Hand.Right ? v.high : v.low;
}

/** Altura de la voz principal de un evento, que no depende de la digitacion. */
function principalPitch(hand: Hand, ev: FingeringEvent): Midi {
  return hand === Hand.Right ? ev.pitches[ev.pitches.length - 1]! : ev.pitches[0]!;
}

/**
 * Coste de pasar de un evento al siguiente.
 *
 * La apertura se mide sobre las dos voces externas y se promedia: para eventos
 * de una sola nota las dos coinciden y la formula se reduce exactamente al caso
 * melodico del articulo. Encima van las reglas de par (8, 9 y 12) sobre la voz
 * principal.
 */
function transitionCost(
  hand: Hand,
  a: FingeringEvent,
  fa: readonly Finger[],
  b: FingeringEvent,
  fb: readonly Finger[],
  w: FingeringWeights,
): number {
  const va = voices(a, fa);
  const vb = voices(b, fb);

  const lowCost = spanCost(hand, va.low.finger, vb.low.finger, vb.low.pitch - va.low.pitch);
  const highCost = spanCost(hand, va.high.finger, vb.high.finger, vb.high.pitch - va.high.pitch);
  if (!Number.isFinite(lowCost) && !Number.isFinite(highCost)) {
    return Number.POSITIVE_INFINITY;
  }

  // Una voz puede ser impracticable mientras la otra no lo es (un acorde que se
  // abre mucho por abajo). Se promedian solo las practicables.
  const parts = [lowCost, highCost].filter((c) => Number.isFinite(c));
  const span = parts.reduce((s, c) => s + c, 0) / parts.length;

  const pair = pairContextCost(
    hand,
    principalVoice(hand, a, fa),
    principalVoice(hand, b, fb),
    w,
  );

  return w.stretchAndSpan * span + pair;
}

/** Regla 7: Three-Four-Five, sobre la terna de dedos de la voz principal. */
function threeFourFiveCost(
  f1: Finger,
  f2: Finger,
  f3: Finger,
  w: FingeringWeights,
): number {
  const set = new Set([f1, f2, f3]);
  return set.size === 3 && set.has(3) && set.has(4) && set.has(5) ? w.threeFourFive : 0;
}

/** Reglas 4, 5 y 7, sobre la terna de eventos (t-2, t-1, t). */
function tripleCost(
  hand: Hand,
  a: FingeringEvent,
  fa: readonly Finger[],
  b: FingeringEvent,
  fb: readonly Finger[],
  c: FingeringEvent,
  fc: readonly Finger[],
  w: FingeringWeights,
): number {
  const n1 = principalVoice(hand, a, fa);
  const n2 = principalVoice(hand, b, fb);
  const n3 = principalVoice(hand, c, fc);
  return (
    positionChangeCost(hand, n1.pitch, n1.finger, n2.pitch, n2.finger, n3.pitch, n3.finger, w) +
    threeFourFiveCost(n1.finger, n2.finger, n3.finger, w)
  );
}

export interface FingeringResult {
  /** Dedos por evento, en el mismo orden (grave a agudo) que las alturas. */
  fingers: Finger[][];
  /** Puntuacion de dificultad total del modelo. */
  totalCost: number;
}

/**
 * Calcula la digitacion de menor dificultad para una secuencia de eventos de
 * una mano.
 *
 * Si la secuencia es impracticable segun el modelo (un salto mayor que MaxPrac
 * entre dos notas, por ejemplo), la restriccion dura se relaja: en vez de
 * fallar, se cobra una penalizacion grande y se sigue, de modo que la funcion
 * siempre devuelve una digitacion jugable. En una app de practica es preferible
 * mostrar un dedo subobtimo a no mostrar ninguno.
 */
export function solveFingering(
  hand: Hand,
  events: readonly FingeringEvent[],
  weights: Partial<FingeringWeights> = {},
): FingeringResult {
  const w = { ...PARNCUTT_WEIGHTS, ...weights };
  if (events.length === 0) return { fingers: [], totalCost: 0 };

  const candidates = events.map((ev) => {
    const cands = fingerCandidates(hand, ev.pitches.length);
    // Un acorde de mas de cinco notas no cabe en una mano. En vez de dejar
    // notas sin dedo, se reparte de forma degradada: la app siempre pinta un
    // numero sobre cada nota.
    if (cands.length === 0) {
      const fallback: Finger[] = ev.pitches.map((_, i) => {
        const f = Math.min(5, i + 1) as Finger;
        return hand === Hand.Right ? f : ((6 - f) as Finger);
      });
      return [fallback];
    }
    return cands;
  });

  // Las reglas 10 y 11 solo miran el color de las teclas vecinas, no sus dedos,
  // asi que su coste es local a cada evento y se puede precalcular.
  const principalPitches = events.map((ev) => principalPitch(hand, ev));

  const localCost = (t: number, candidateIndex: number): number => {
    const fingers = candidates[t]![candidateIndex]!;
    const chord = chordInternalCost(hand, events[t]!.pitches, fingers, w);
    if (!Number.isFinite(chord)) return Number.POSITIVE_INFINITY;
    const principal = principalVoice(hand, events[t]!, fingers);
    // Regla 6 ya esta contada dentro de chordInternalCost para cada dedo, asi
    // que aqui solo se anade la parte de teclas negras (reglas 10 y 11).
    const black = noteContextCost(
      principal.pitch,
      principal.finger,
      t > 0 ? principalPitches[t - 1]! : null,
      t + 1 < events.length ? principalPitches[t + 1]! : null,
      w,
    );
    const weakAlreadyCounted =
      principal.finger === 4 || principal.finger === 5 ? w.weakFinger : 0;
    return chord + black - weakAlreadyCounted;
  };

  // Penalizacion finita en lugar de Infinity, para que el DP siempre encuentre
  // un camino aunque el pasaje sea impracticable segun el modelo. En una app de
  // practica es preferible mostrar un dedo subobtimo a no mostrar ninguno.
  const IMPRACTICAL = 1000;
  const finite = (x: number) => (Number.isFinite(x) ? x : IMPRACTICAL);

  // Capa inicial: estado (-1, i), es decir "no hay evento anterior al 0".
  let prevLayer = new Map<string, { cost: number; path: number[] }>();
  for (let i = 0; i < candidates[0]!.length; i++) {
    prevLayer.set(`-1,${i}`, { cost: finite(localCost(0, i)), path: [i] });
  }

  for (let t = 1; t < events.length; t++) {
    const layer = new Map<string, { cost: number; path: number[] }>();

    for (const [key, cell] of prevLayer) {
      const [prevPrevStr, prevStr] = key.split(",");
      const prevPrevIdx = Number(prevPrevStr);
      const prevIdx = Number(prevStr);

      for (let i = 0; i < candidates[t]!.length; i++) {
        const fCur = candidates[t]![i]!;
        let cost = cell.cost;
        cost += finite(localCost(t, i));
        cost += finite(
          transitionCost(hand, events[t - 1]!, candidates[t - 1]![prevIdx]!, events[t]!, fCur, w),
        );
        if (prevPrevIdx >= 0) {
          cost += finite(
            tripleCost(
              hand,
              events[t - 2]!,
              candidates[t - 2]![prevPrevIdx]!,
              events[t - 1]!,
              candidates[t - 1]![prevIdx]!,
              events[t]!,
              fCur,
              w,
            ),
          );
        }

        const nextKey = `${prevIdx},${i}`;
        const existing = layer.get(nextKey);
        if (!existing || cost < existing.cost) {
          layer.set(nextKey, { cost, path: [...cell.path, i] });
        }
      }
    }
    prevLayer = layer;
  }

  let best: { cost: number; path: number[] } | null = null;
  for (const cell of prevLayer.values()) {
    if (!best || cell.cost < best.cost) best = cell;
  }
  if (!best) return { fingers: events.map(() => []), totalCost: 0 };

  return {
    fingers: best.path.map((idx, t) => candidates[t]![idx]!),
    totalCost: best.cost,
  };
}
