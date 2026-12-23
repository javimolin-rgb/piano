/**
 * Digitacion automatica.
 *
 * Implementa el modelo ergonomico de Parncutt, Sloboda, Clarke, Raekallio y
 * Desain (1997), "An Ergonomic Model of Keyboard Fingering for Melodic
 * Fragments", Music Perception 14(4), 341-382, con sus doce reglas y su tabla
 * de aperturas, y lo extiende a polifonia (el articulo solo cubre fragmentos
 * melodicos monofonicos).
 *
 * Idea del modelo
 * ---------------
 * Cada par de dedos tiene seis umbrales de apertura en semitonos:
 *
 *   MinPrac < MinComf <= MinRel <= MaxRel <= MaxComf < MaxPrac
 *
 * "Prac" es lo fisicamente posible, "Comf" lo comodo y "Rel" lo relajado. Una
 * digitacion acumula puntos de dificultad al salirse de esas bandas, mas
 * penalizaciones por cambios de posicion, por usar dedos debiles y por poner
 * pulgar o menique en teclas negras. La digitacion predicha es la de menor
 * puntuacion total.
 *
 * Busqueda
 * --------
 * Las reglas abarcan hasta tres notas consecutivas, asi que el optimo se busca
 * con programacion dinamica de segundo orden: el estado es el par
 * (asignacion del evento anterior, asignacion del evento actual) y la
 * transicion anade el coste de la terna. Con backtracking se recupera el
 * optimo global de la frase, no un minimo local.
 *
 * Convenio de signos
 * ------------------
 * La Tabla 1 esta escrita para la mano derecha y para pares f-g con f < g, con
 * intervalos positivos hacia el agudo. El articulo da dos reglas de reflexion
 * que aqui se aplican literalmente:
 *
 *   - Par inverso en la misma mano: se cambia el signo y se intercambian
 *     "Max" y "Min". Asi MaxPrac(2-1) = -MinPrac(1-2) = 5 semitonos.
 *   - Mano izquierda: lo mismo, cambiando el signo de los intervalos.
 */

import { isBlackKey } from "./pitch.js";
import { Hand, type Finger, type Midi } from "./types.js";

/** Los seis umbrales de apertura de un par de dedos, en semitonos. */
export interface SpanLimits {
  minPrac: number;
  minComf: number;
  minRel: number;
  maxRel: number;
  maxComf: number;
  maxPrac: number;
}

/**
 * Tabla 1 del articulo, literal: mano derecha, pares f-g con f < g,
 * intervalos en semitonos, positivo = ascendente.
 */
const PARNCUTT_TABLE_1: Record<string, SpanLimits> = {
  "1-2": { minPrac: -5, minComf: -3, minRel: 1, maxRel: 5, maxComf: 8, maxPrac: 10 },
  "1-3": { minPrac: -4, minComf: -2, minRel: 3, maxRel: 7, maxComf: 10, maxPrac: 12 },
  "1-4": { minPrac: -3, minComf: -1, minRel: 5, maxRel: 9, maxComf: 12, maxPrac: 14 },
  "1-5": { minPrac: -1, minComf: 1, minRel: 7, maxRel: 10, maxComf: 13, maxPrac: 15 },
  "2-3": { minPrac: 1, minComf: 1, minRel: 1, maxRel: 2, maxComf: 3, maxPrac: 5 },
  "2-4": { minPrac: 1, minComf: 1, minRel: 3, maxRel: 4, maxComf: 5, maxPrac: 7 },
  "2-5": { minPrac: 2, minComf: 2, minRel: 5, maxRel: 6, maxComf: 8, maxPrac: 10 },
  "3-4": { minPrac: 1, minComf: 1, minRel: 1, maxRel: 2, maxComf: 2, maxPrac: 4 },
  "3-5": { minPrac: 1, minComf: 1, minRel: 3, maxRel: 4, maxComf: 5, maxPrac: 7 },
  "4-5": { minPrac: 1, minComf: 1, minRel: 1, maxRel: 2, maxComf: 3, maxPrac: 5 },
};

/** Reflexion: invierte el par cambiando signo e intercambiando Max/Min. */
function reflect(s: SpanLimits): SpanLimits {
  return {
    minPrac: -s.maxPrac,
    minComf: -s.maxComf,
    minRel: -s.maxRel,
    maxRel: -s.minRel,
    maxComf: -s.minComf,
    maxPrac: -s.minPrac,
  };
}

/**
 * Umbrales para pasar del dedo `from` al dedo `to` en la mano indicada,
 * midiendo el intervalo como (altura de `to`) - (altura de `from`).
 *
 * Devuelve null si los dedos son iguales: el modelo no permite repetir dedo
 * entre notas distintas.
 */
export function spanLimits(hand: Hand, from: Finger, to: Finger): SpanLimits | null {
  if (from === to) return null;
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const base = PARNCUTT_TABLE_1[`${lo}-${hi}`]!;
  // Par inverso dentro de la mano derecha.
  const rightHand = from < to ? base : reflect(base);
  // La mano izquierda es la imagen especular de la derecha.
  return hand === Hand.Right ? rightHand : reflect(rightHand);
}

/**
 * Umbrales para el mismo dedo en dos notas distintas: todos cero.
 *
 * La nota al pie de la Tabla 1 lo dice explicitamente ("if they were included,
 * all corresponding values in the table would be zero"). El modelo no permite
 * repetir dedo entre dos notas *consecutivas*, por eso `spanLimits` devuelve
 * null; pero las reglas 4 y 5 si miran el par (nota1, nota3) de una terna, y
 * ahi el mismo dedo si puede repetirse, con una nota intermedia por medio. En
 * ese caso la mano tiene que desplazarse el intervalo entero, que es justo lo
 * que mide un cambio de posicion.
 */
const ZERO_LIMITS: SpanLimits = {
  minPrac: 0,
  minComf: 0,
  minRel: 0,
  maxRel: 0,
  maxComf: 0,
  maxPrac: 0,
};

/** True si el par de dedos incluye el pulgar. */
function involvesThumb(a: Finger, b: Finger): boolean {
  return a === 1 || b === 1;
}

/**
 * Reglas 1, 2 y 3: coste de la apertura entre dos notas consecutivas.
 *
 * - Stretch: 2 puntos por semitono que el intervalo excede MaxComf o queda por
 *   debajo de MinComf.
 * - Small-Span: por cada semitono por debajo de MinRel, 1 punto si el par
 *   incluye el pulgar y 2 si no.
 * - Large-Span: por cada semitono por encima de MaxRel, 1 punto si el par
 *   incluye el pulgar y 2 si no.
 *
 * Reproduce la Tabla 2 del articulo. Devuelve Infinity si el intervalo queda
 * fuera de [MinPrac, MaxPrac], que el modelo declara impracticable.
 */
export function spanCost(
  hand: Hand,
  fromFinger: Finger,
  toFinger: Finger,
  interval: number,
): number {
  const s = spanLimits(hand, fromFinger, toFinger);
  if (!s) return Number.POSITIVE_INFINITY;
  if (interval < s.minPrac || interval > s.maxPrac) return Number.POSITIVE_INFINITY;

  const thumb = involvesThumb(fromFinger, toFinger);
  const perSemitone = thumb ? 1 : 2;

  let points = 0;
  // Regla 1: Stretch.
  if (interval > s.maxComf) points += 2 * (interval - s.maxComf);
  else if (interval < s.minComf) points += 2 * (s.minComf - interval);
  // Regla 2: Small-Span.
  if (interval < s.minRel) points += perSemitone * (s.minRel - interval);
  // Regla 3: Large-Span.
  if (interval > s.maxRel) points += perSemitone * (interval - s.maxRel);

  return points;
}

/** Pesos de las reglas. Por defecto, los del articulo. */
export interface FingeringWeights {
  stretchAndSpan: number;
  positionChangeCount: number;
  positionChangeSize: number;
  weakFinger: number;
  threeFourFive: number;
  threeToFour: number;
  fourOnBlack: number;
  thumbOnBlack: number;
  fiveOnBlack: number;
  thumbPassing: number;
}

export const PARNCUTT_WEIGHTS: FingeringWeights = {
  stretchAndSpan: 1,
  positionChangeCount: 1,
  positionChangeSize: 1,
  weakFinger: 1,
  threeFourFive: 1,
  threeToFour: 1,
  fourOnBlack: 1,
  thumbOnBlack: 1,
  fiveOnBlack: 1,
  thumbPassing: 1,
};

/**
 * Reglas 4 y 5: cambios de posicion de la mano, evaluadas sobre la terna
 * (nota1, nota2, nota3).
 *
 * Hay cambio de posicion cuando el intervalo entre la primera y la tercera
 * nota se sale de [MinComf, MaxComf] para el par de dedos (f1, f3).
 *
 * - Cambio completo (2 puntos): el dedo de la nota intermedia es el pulgar, su
 *   altura queda entre las otras dos y el intervalo 1-3 se sale ademas de
 *   [MinPrac, MaxPrac].
 * - Cualquier otro cambio es medio cambio (1 punto).
 * - Caso especial del articulo: cambiar de dedo sobre una nota repetida con
 *   una nota intermedia (p.ej. Do4-Fa4-Do4 con 2-5-1) cuenta como medio cambio
 *   de tamano cero: 1 punto de recuento y 0 de tamano.
 *
 * Regla 5 anade el desvio en semitonos respecto a la banda comoda.
 */
export function positionChangeCost(
  hand: Hand,
  p1: Midi,
  f1: Finger,
  p2: Midi,
  f2: Finger,
  p3: Midi,
  f3: Finger,
  w: FingeringWeights = PARNCUTT_WEIGHTS,
): number {
  // Caso especial: nota repetida con dedo distinto y una nota en medio.
  if (p1 === p3 && f1 !== f3) {
    return w.positionChangeCount * 1;
  }

  // Con el mismo dedo en la primera y la tercera nota, todos los umbrales son
  // cero: cualquier intervalo distinto de cero obliga a mover la mano entero.
  const s13 = spanLimits(hand, f1, f3) ?? ZERO_LIMITS;

  const interval13 = p3 - p1;
  const belowComf = interval13 < s13.minComf;
  const aboveComf = interval13 > s13.maxComf;
  if (!belowComf && !aboveComf) return 0;

  const outsidePrac = interval13 < s13.minPrac || interval13 > s13.maxPrac;
  const pivotIsThumb = f2 === 1;
  const pivotBetween = (p2 > p1 && p2 < p3) || (p2 < p1 && p2 > p3);
  const fullChange = pivotIsThumb && pivotBetween && outsidePrac;

  // Regla 4.
  let points = w.positionChangeCount * (fullChange ? 2 : 1);
  // Regla 5.
  const size = belowComf ? s13.minComf - interval13 : interval13 - s13.maxComf;
  points += w.positionChangeSize * size;
  return points;
}

/**
 * Reglas 6, 10 y 11: coste que depende del dedo actual y del *color* de las
 * teclas vecinas, no de los dedos vecinos.
 *
 * Al no depender de los dedos de alrededor, este coste es local: se puede
 * calcular para cada nota sin que participe la programacion dinamica, porque
 * las alturas vecinas ya se conocen antes de digitar.
 *
 * @param prevPitch altura de la nota anterior, o null si es la primera.
 * @param nextPitch altura de la nota siguiente, o null si es la ultima.
 */
export function noteContextCost(
  pitch: Midi,
  finger: Finger,
  prevPitch: Midi | null,
  nextPitch: Midi | null,
  w: FingeringWeights = PARNCUTT_WEIGHTS,
): number {
  let points = 0;
  const black = isBlackKey(pitch);

  // Regla 6: Weak-Finger. 1 punto cada vez que se usa el 4 o el 5.
  if (finger === 4 || finger === 5) points += w.weakFinger;

  // Regla 10: Thumb-on-Black. 1 punto por el pulgar en negra, mas 2 si la nota
  // inmediatamente anterior es blanca y 2 mas si la siguiente es blanca.
  if (finger === 1 && black) {
    points += w.thumbOnBlack;
    if (prevPitch !== null && !isBlackKey(prevPitch)) points += 2 * w.thumbOnBlack;
    if (nextPitch !== null && !isBlackKey(nextPitch)) points += 2 * w.thumbOnBlack;
  }

  // Regla 11: Five-on-Black. Si el 5 esta en negra y ambas vecinas tambien son
  // negras, 0 puntos. 2 por vecina blanca anterior y 2 por posterior.
  if (finger === 5 && black) {
    if (prevPitch !== null && !isBlackKey(prevPitch)) points += 2 * w.fiveOnBlack;
    if (nextPitch !== null && !isBlackKey(nextPitch)) points += 2 * w.fiveOnBlack;
  }

  return points;
}

/**
 * Reglas 8, 9 y 12: coste de pasar de un dedo al siguiente.
 *
 * Estas si dependen de los dos dedos, asi que entran en la transicion del
 * enrejado.
 */
export function pairContextCost(
  hand: Hand,
  prev: { pitch: Midi; finger: Finger },
  cur: { pitch: Midi; finger: Finger },
  w: FingeringWeights = PARNCUTT_WEIGHTS,
): number {
  let points = 0;

  // Regla 8: Three-to-Four. 1 punto cada vez que al dedo 3 le sigue el 4.
  if (prev.finger === 3 && cur.finger === 4) points += w.threeToFour;

  // Regla 9: Four-on-Black. Dedos 3 y 4 consecutivos en cualquier orden, con
  // el 3 en blanca y el 4 en negra.
  const pair: Array<[Finger, Midi]> = [
    [prev.finger, prev.pitch],
    [cur.finger, cur.pitch],
  ];
  const three = pair.find(([f]) => f === 3);
  const four = pair.find(([f]) => f === 4);
  if (three && four && !isBlackKey(three[1]) && isBlackKey(four[1])) {
    points += w.fourOnBlack;
  }

  // Regla 12: Thumb-Passing.
  points += thumbPassingCost(hand, prev.pitch, prev.finger, cur.pitch, cur.finger, w);

  return points;
}

/**
 * Conveniencia que combina las reglas 6 a 12 para una nota con sus dos vecinas
 * completas. Se conserva porque es la forma mas legible de comprobar las
 * reglas en un test; el solver usa las dos mitades por separado para no
 * contarlas dos veces.
 */
export function fingerContextCost(
  hand: Hand,
  pitch: Midi,
  finger: Finger,
  prev: { pitch: Midi; finger: Finger } | null,
  next: { pitch: Midi; finger: Finger } | null,
  w: FingeringWeights = PARNCUTT_WEIGHTS,
): number {
  let points = noteContextCost(pitch, finger, prev?.pitch ?? null, next?.pitch ?? null, w);
  if (prev) points += pairContextCost(hand, prev, { pitch, finger }, w);
  return points;
}

/**
 * Regla 12: Thumb-Passing.
 *
 * Hay paso cuando el orden de los dedos y el de las alturas se contradicen con
 * el pulgar de por medio. En la mano derecha eso ocurre al ir de un dedo largo
 * al pulgar subiendo (el pulgar pasa por debajo) o del pulgar a un dedo largo
 * bajando (el dedo pasa por encima). En la izquierda, al reves.
 *
 * - 1 punto si el paso es al mismo nivel (blanca a blanca o negra a negra).
 * - 3 puntos si la nota grave es blanca tocada con un dedo que no es el pulgar
 *   y la aguda es negra tocada con el pulgar.
 */
export function thumbPassingCost(
  hand: Hand,
  p1: Midi,
  f1: Finger,
  p2: Midi,
  f2: Finger,
  w: FingeringWeights = PARNCUTT_WEIGHTS,
): number {
  const ascending = p2 > p1;
  const thumbToFinger = f1 === 1 && f2 !== 1;
  const fingerToThumb = f1 !== 1 && f2 === 1;

  // Direccion en la que el paso es un cruce real, segun la mano.
  const isPass =
    hand === Hand.Right
      ? (fingerToThumb && ascending) || (thumbToFinger && !ascending)
      : (fingerToThumb && !ascending) || (thumbToFinger && ascending);
  if (!isPass || p1 === p2) return 0;

  const lower = ascending ? { p: p1, f: f1 } : { p: p2, f: f2 };
  const upper = ascending ? { p: p2, f: f2 } : { p: p1, f: f1 };

  // El caso dificil: grave en blanca con dedo largo, aguda en negra con pulgar.
  if (!isBlackKey(lower.p) && lower.f !== 1 && isBlackKey(upper.p) && upper.f === 1) {
    return 3 * w.thumbPassing;
  }
  // Mismo nivel.
  if (isBlackKey(p1) === isBlackKey(p2)) return 1 * w.thumbPassing;
  // De dedo largo en negra a pulgar en blanca (o al reves): el caso facil.
  return 0;
}
