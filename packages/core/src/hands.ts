/**
 * Separacion inteligente de manos.
 *
 * El modelo de transcripcion devuelve una nube de notas sin saber que mano las
 * toca. Repartirlas no es "lo grave a la izquierda y lo agudo a la derecha":
 * ese criterio parte acordes por la mitad, obliga a saltos imposibles y falla
 * en cuanto las manos se acercan o se cruzan.
 *
 * Formulacion
 * -----------
 * Se agrupan las notas en eventos (ataques simultaneos). Dentro de un evento,
 * una reparticion sin cruce queda definida por un unico numero: cuantas notas,
 * contadas de grave a agudo, van a la izquierda. Un evento de n notas tiene
 * entonces n+1 repartos candidatos en vez de 2^n.
 *
 * Sobre esa cadena de eventos se corre Viterbi. El estado del evento t es su
 * punto de corte k_t, y el coste total es
 *
 *     C = sum_t [ local(k_t) + transicion(k_{t-1}, k_t) ]
 *
 * donde `local` castiga manos que no abarcan fisicamente su acorde y repartos
 * contrarios a la tesitura, y `transicion` castiga el desplazamiento de cada
 * mano entre eventos. El optimo global se recupera con backtracking, asi que
 * una decision al principio de la frase puede cambiar por lo que pasa despues:
 * eso es lo que un criterio voraz no puede hacer.
 *
 * Terminos de coste
 * -----------------
 * 1. Apertura: una mano adulta abarca comodamente una octava (12 semitonos) y
 *    como mucho una decima (16). Pasarse se penaliza de forma cuadratica.
 * 2. Desplazamiento: saltar la mano cuesta, y cuesta mas cuanto mas seguidos
 *    van los eventos (saltar una decima en 80 ms es irreal; en 2 s, trivial).
 * 3. Tesitura: sesgo suave hacia un punto de corte adaptativo, no hacia el Do
 *    central fijo. En una pieza aguda ambas manos estan por encima del Do4 y un
 *    umbral fijo mandaria todo a la derecha.
 * 4. Cruce: la izquierda por encima de la derecha se permite pero se penaliza,
 *    porque existe en el repertorio y prohibirlo produce saltos peores.
 * 5. Reparto: tener una mano parada mientras la otra toca seis notas se
 *    penaliza levemente, para que las texturas densas se repartan.
 */

import { Hand, type Midi, type Seconds } from "./types.js";

/** Lo minimo que necesita el separador de cada nota. */
export interface HandSeparationInput {
  midi: Midi;
  onsetSec: Seconds;
  offsetSec: Seconds;
}

export interface HandSeparationOptions {
  /** Apertura comoda, en semitonos. Una octava. */
  comfortableSpan: number;
  /** Apertura maxima absoluta. Mas alla, el reparto se considera invalido. */
  maxSpan: number;
  /** Peso del castigo por exceso de apertura. */
  spanWeight: number;
  /** Peso del castigo por desplazamiento de mano. */
  movementWeight: number;
  /** Peso del sesgo de tesitura. */
  tessituraWeight: number;
  /** Peso del castigo por cruce de manos. */
  crossingWeight: number;
  /** Peso del castigo por reparto desequilibrado. */
  balanceWeight: number;
  /**
   * Peso del castigo por pasar una linea de una mano a la otra.
   *
   * Sin este termino, una melodia a una voz se reparte entre las dos manos: el
   * sesgo de tesitura empuja cada nota hacia su lado del corte y la mano que
   * esta parada no paga desplazamiento, asi que alternar sale gratis. Un
   * pianista no hace eso: una linea sola se toca con una mano. El traspaso
   * tiene que costar algo, pero menos que mover una mano sola dos octavas, para
   * que en una textura de bajo + melodia el traspaso siga siendo lo barato.
   */
  handoverWeight: number;
  /**
   * Ventana para considerar dos ataques simultaneos, en segundos. Un acorde
   * tocado por un humano o estimado por el modelo no cae en la misma muestra.
   */
  chordWindowSec: Seconds;
  /**
   * Constante de tiempo del desplazamiento, en segundos. Mover la mano en
   * menos de esto es caro; por encima, el coste se diluye.
   */
  movementTimeConstantSec: Seconds;
}

export const DEFAULT_HAND_OPTIONS: HandSeparationOptions = {
  // Una septima menor. Estaba puesto en 12, una octava, y eso hacia que
  // `spanCost` cobrase **cero** por una mano que abarcase la octava entera:
  // con octavas paralelas, al solucionador le salia gratis dar las dos notas a
  // la derecha y ahorrarse el movimiento de la izquierda, asi que la mano
  // izquierda se desentendia a mitad de la pieza. Barrido sobre cuatro piezas
  // de mano conocida (40 notas): de 6 a 11 todo sale bien, y 12 es el unico
  // valor del rango que falla.
  comfortableSpan: 10,
  maxSpan: 16,
  spanWeight: 6,
  movementWeight: 1.0,
  tessituraWeight: 0.35,
  crossingWeight: 4,
  balanceWeight: 0.25,
  chordWindowSec: 0.05,
  movementTimeConstantSec: 0.35,
  handoverWeight: 0.6,
};

/** Un grupo de notas con el mismo ataque. */
export interface OnsetEvent<T extends { midi: Midi; onsetSec: Seconds }> {
  startSec: Seconds;
  /** Indices en el array original, ordenados de grave a agudo. */
  members: number[];
  /** Alturas correspondientes, ordenadas de grave a agudo. */
  pitches: Midi[];
  notes: T[];
}

/**
 * Agrupa notas en eventos de ataque simultaneo.
 *
 * El agrupado es por enlace simple con una ventana deslizante: una nota entra
 * en el evento abierto si su ataque esta a menos de `windowSec` del *primer*
 * ataque del evento. Anclar en el primero y no en el ultimo evita que un
 * arpegio rapido se funda en un solo acorde gigante por efecto cadena.
 */
export function groupByOnset<T extends { midi: Midi; onsetSec: Seconds }>(
  notes: readonly T[],
  windowSec: Seconds,
): OnsetEvent<T>[] {
  const order = notes
    .map((_, i) => i)
    .sort((a, b) => {
      const d = notes[a]!.onsetSec - notes[b]!.onsetSec;
      return d !== 0 ? d : notes[a]!.midi - notes[b]!.midi;
    });

  const events: OnsetEvent<T>[] = [];
  let current: number[] = [];
  let anchor = Number.NEGATIVE_INFINITY;

  const flush = () => {
    if (current.length === 0) return;
    current.sort((a, b) => notes[a]!.midi - notes[b]!.midi);
    events.push({
      startSec: Math.min(...current.map((i) => notes[i]!.onsetSec)),
      members: current,
      pitches: current.map((i) => notes[i]!.midi),
      notes: current.map((i) => notes[i]!),
    });
    current = [];
  };

  for (const idx of order) {
    const t = notes[idx]!.onsetSec;
    if (current.length === 0) {
      anchor = t;
      current.push(idx);
    } else if (t - anchor <= windowSec) {
      current.push(idx);
    } else {
      flush();
      anchor = t;
      current.push(idx);
    }
  }
  flush();
  return events;
}

/** Coste de que una mano tenga que abarcar `span` semitonos. */
function spanCost(span: number, o: HandSeparationOptions): number {
  if (span <= o.comfortableSpan) return 0;
  const excess = span - o.comfortableSpan;
  // Cuadratico: pasarse un semitono es casi gratis, pasarse seis es prohibitivo.
  const base = o.spanWeight * (excess / (o.maxSpan - o.comfortableSpan)) ** 2;
  // Mas alla del maximo absoluto, el coste crece sin techo util.
  return span > o.maxSpan ? base + o.spanWeight * 10 * (span - o.maxSpan) : base;
}

/**
 * Punto de corte adaptativo entre manos.
 *
 * Se calcula sobre la distribucion real de alturas de la pieza en lugar de
 * fijar el Do central. Se usa la mediana ponderada por duracion: las notas
 * largas (los bajos sostenidos) pesan mas que los adornos rapidos, asi que el
 * corte cae en el hueco natural entre el acompanamiento y la melodia.
 */
export function adaptiveSplitPoint(notes: readonly HandSeparationInput[]): number {
  if (notes.length === 0) return 60;
  const weighted = notes
    .map((n) => ({
      midi: n.midi,
      w: Math.max(0.05, n.offsetSec - n.onsetSec),
    }))
    .sort((a, b) => a.midi - b.midi);
  const total = weighted.reduce((s, x) => s + x.w, 0);
  let acc = 0;
  for (const x of weighted) {
    acc += x.w;
    if (acc >= total / 2) return x.midi;
  }
  return weighted[weighted.length - 1]!.midi;
}

/**
 * Si la pieza entera es para una mano, y cual.
 *
 * Devuelve `null` cuando hace falta repartir de verdad.
 *
 * El alcance se compara contra `maxSpan`, el maximo absoluto de una mano, y no
 * contra el comodo: una melodia que recorre una decima sigue siendo de una
 * mano, solo que desplazandola, que es justo lo que se hace al tocar.
 *
 * La mano la decide el registro, no la mediana de la pieza: una melodia aguda
 * se toca con la derecha aunque sea lo unico que suene. El limite es el Do
 * central, que es donde esta la frontera en la escritura para teclado.
 */
function singleHandPiece(
  notes: readonly HandSeparationInput[],
  events: ReadonlyArray<OnsetEvent<HandSeparationInput>>,
  o: HandSeparationOptions,
): Hand | null {
  // Lo que decide no es el ambito de la pieza entera, sino el de lo que suena
  // **a la vez**: una melodia puede recorrer tres octavas con una sola mano,
  // porque la va desplazando, pero dos notas simultaneas separadas mas de lo
  // que una mano abarca son necesariamente de dos manos. Medido sobre un
  // alberti agudo con la melodia en Mi6 y el acompanamiento en Do5, mirar solo
  // el ambito total lo daba por una mano y era exactamente al reves.
  for (const event of events) {
    // Cinco dedos: mas notas a la vez exigen dos manos, por juntas que esten.
    if (event.members.length > 5) return null;
  }

  // Ambito de cada conjunto de notas que se solapan en el tiempo. Se recorre
  // por eventos de inicio y de final, que es lineal y no cuadratico.
  const bounds = notes
    .map((n, i) => [
      { at: n.onsetSec, delta: 1, i },
      { at: n.offsetSec, delta: -1, i },
    ])
    .flat()
    .sort((a, b) => a.at - b.at || a.delta - b.delta);
  const sounding = new Set<number>();
  for (const edge of bounds) {
    if (edge.delta < 0) {
      sounding.delete(edge.i);
      continue;
    }
    sounding.add(edge.i);
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (const i of sounding) {
      lo = Math.min(lo, notes[i]!.midi);
      hi = Math.max(hi, notes[i]!.midi);
    }
    // Una octava ya cuenta como dos manos, aunque una sola pueda abrirla. En
    // la escritura para teclado, dos notas simultaneas a una octava o mas son
    // casi siempre dos voces, y para estudiar conviene que lo sean: quien
    // practica octavas paralelas quiere poder trabajar cada mano por separado.
    if (hi - lo >= OCTAVE) return null;
  }

  // Ponderada por duracion, igual que el corte adaptativo: lo que define el
  // registro de una pieza son sus notas largas, no sus adornos.
  let weighted = 0;
  let total = 0;
  for (const n of notes) {
    const w = Math.max(0.05, n.offsetSec - n.onsetSec);
    weighted += n.midi * w;
    total += w;
  }
  const centre = total > 0 ? weighted / total : 60;
  return centre < MIDDLE_C ? Hand.Left : Hand.Right;
}

/** Do central: la frontera entre las dos manos en la escritura para teclado. */
const MIDDLE_C = 60;

/** Una octava: a partir de ahi, dos notas simultaneas son de dos manos. */
const OCTAVE = 12;

interface HandState {
  /** Centro de la mano en el evento anterior donde participo. */
  center: number;
  /** Instante de ese evento. */
  lastSec: Seconds;
}

/**
 * Asigna una mano a cada nota.
 *
 * @returns array paralelo a `notes` con la mano de cada una.
 */
export function separateHands(
  notes: readonly HandSeparationInput[],
  options: Partial<HandSeparationOptions> = {},
): Hand[] {
  const o = { ...DEFAULT_HAND_OPTIONS, ...options };
  const result: Hand[] = new Array(notes.length).fill(Hand.Right);
  if (notes.length === 0) return result;

  const events = groupByOnset(notes, o.chordWindowSec);

  // Una pieza que cabe en una mano no tiene dos.
  //
  // El corte adaptativo es la mediana de alturas de la propia pieza, y eso
  // presupone que hay dos manos que repartir. En una melodia sola -- el caso
  // mas corriente de todos para quien empieza -- la mediana cae en mitad de la
  // linea melodica y la parte en dos: medido, una melodia de Sol4 a Re5
  // terminaba con la mitad de sus notas en la mano izquierda, saltando de una
  // a otra nota a nota. Una melodia no se toca asi.
  //
  // Lo que delata a una pieza de una sola mano es que quepa en una: toda ella
  // dentro del alcance de una mano, y nunca mas notas a la vez de las que una
  // mano puede pulsar. Cuando es asi, no hay reparto que hacer y lo unico que
  // queda por decidir es cual de las dos, que lo dice el registro.
  const oneHand = singleHandPiece(notes, events, o);
  if (oneHand !== null) return new Array(notes.length).fill(oneHand);

  const splitPoint = adaptiveSplitPoint(notes);

  // --- Viterbi ---------------------------------------------------------
  // Para el evento t, el estado k significa "las k notas mas graves van a la
  // izquierda". k = 0 -> todo a la derecha; k = n -> todo a la izquierda.
  interface Cell {
    cost: number;
    prev: number;
    left: HandState | null;
    right: HandState | null;
    /** Si la mano participo en ESTE evento (no en alguno anterior). */
    activeLeft: boolean;
    activeRight: boolean;
  }

  let previous: Cell[] = [];
  // Columnas del enrejado, para el backtracking. Local a la llamada.
  const columns: Cell[][] = [];

  for (let t = 0; t < events.length; t++) {
    const ev = events[t]!;
    const n = ev.pitches.length;
    const current: Cell[] = [];

    for (let k = 0; k <= n; k++) {
      const leftPitches = ev.pitches.slice(0, k);
      const rightPitches = ev.pitches.slice(k);

      // 1. Apertura de cada mano en este evento.
      let local = 0;
      if (leftPitches.length > 1) {
        local += spanCost(leftPitches[leftPitches.length - 1]! - leftPitches[0]!, o);
      }
      if (rightPitches.length > 1) {
        local += spanCost(rightPitches[rightPitches.length - 1]! - rightPitches[0]!, o);
      }

      // 3. Tesitura: cada nota paga por estar en el lado "equivocado" del
      //    corte adaptativo. Se normaliza por semitono para que el termino sea
      //    comparable entre piezas graves y agudas.
      for (const p of leftPitches) {
        if (p > splitPoint) local += o.tessituraWeight * ((p - splitPoint) / 12);
      }
      for (const p of rightPitches) {
        if (p < splitPoint) local += o.tessituraWeight * ((splitPoint - p) / 12);
      }

      // 5. Reparto: un acorde ancho repartido entre las dos manos es mas comodo
      //    que el mismo acorde en una sola, aunque quepa.
      if (n >= 4 && (k === 0 || k === n)) {
        local += o.balanceWeight * n;
      }

      const leftCenter =
        leftPitches.length > 0
          ? leftPitches.reduce((s, p) => s + p, 0) / leftPitches.length
          : null;
      const rightCenter =
        rightPitches.length > 0
          ? rightPitches.reduce((s, p) => s + p, 0) / rightPitches.length
          : null;

      let best = Number.POSITIVE_INFINITY;
      let bestPrev = -1;
      let bestLeft: HandState | null = null;
      let bestRight: HandState | null = null;

      const candidates = t === 0 ? [null] : previous.map((_, i) => i);

      for (const pi of candidates) {
        const prevCell = pi === null ? null : previous[pi]!;
        let transition = 0;

        const prevLeft = prevCell?.left ?? null;
        const prevRight = prevCell?.right ?? null;

        // 2. Desplazamiento de cada mano, atenuado por el tiempo disponible.
        if (leftCenter !== null && prevLeft) {
          transition += movementCost(prevLeft, leftCenter, ev.startSec, o);
        }
        if (rightCenter !== null && prevRight) {
          transition += movementCost(prevRight, rightCenter, ev.startSec, o);
        }

        // 6. Traspaso: traer a la mano que estaba parada mientras la otra deja
        //    de tocar es un relevo, y los relevos cuestan coordinacion. Solo se
        //    cobra cuando el evento anterior usaba exactamente la otra mano, que
        //    es el caso de una linea a una voz saltando de mano.
        if (prevCell) {
          const prevUsedLeft = prevCell.activeLeft;
          const prevUsedRight = prevCell.activeRight;
          const usesLeft = leftCenter !== null;
          const usesRight = rightCenter !== null;
          const handover =
            (usesLeft && !usesRight && prevUsedRight && !prevUsedLeft) ||
            (usesRight && !usesLeft && prevUsedLeft && !prevUsedRight);
          if (handover) transition += o.handoverWeight;
        }

        // 4. Cruce: comparado con donde estaba la otra mano.
        if (leftCenter !== null && rightCenter !== null && leftCenter > rightCenter) {
          transition += o.crossingWeight;
        }
        if (leftCenter !== null && prevRight && leftCenter > prevRight.center + 2) {
          transition += o.crossingWeight * 0.5;
        }
        if (rightCenter !== null && prevLeft && rightCenter < prevLeft.center - 2) {
          transition += o.crossingWeight * 0.5;
        }

        const total = (prevCell?.cost ?? 0) + local + transition;
        if (total < best) {
          best = total;
          bestPrev = pi ?? -1;
          // Una mano que no toca en este evento conserva su posicion y la marca
          // de tiempo de la ultima vez que toco. No hace falta devolverla a una
          // posicion neutra: el factor de urgencia de `movementCost` ya hace que
          // reincorporarse tras un silencio largo sea barato por si solo.
          bestLeft = leftCenter !== null ? { center: leftCenter, lastSec: ev.startSec } : prevLeft;
          bestRight = rightCenter !== null ? { center: rightCenter, lastSec: ev.startSec } : prevRight;
        }
      }

      current.push({
        cost: best,
        prev: bestPrev,
        left: bestLeft,
        right: bestRight,
        activeLeft: leftPitches.length > 0,
        activeRight: rightPitches.length > 0,
      });
    }

    previous = current;
    // Se guarda la columna para el backtracking.
    columns.push(current);
  }

  // Backtracking desde la celda final mas barata.
  let k = argmin(previous.map((c) => c.cost));
  for (let t = events.length - 1; t >= 0; t--) {
    const ev = events[t]!;
    for (let i = 0; i < ev.members.length; i++) {
      result[ev.members[i]!] = i < k ? Hand.Left : Hand.Right;
    }
    k = columns[t]![k]!.prev;
    if (k < 0) k = 0;
  }

  return result;
}

/**
 * Coste de mover una mano desde `state.center` hasta `target`.
 *
 * El factor temporal es 1 / (1 + dt/tau): instantaneo cuesta el doble que a
 * una constante de tiempo de distancia, y tiende a cero cuando hay tiempo de
 * sobra. El desplazamiento se mide en octavas para que el peso sea legible.
 */
function movementCost(
  state: HandState,
  target: number,
  nowSec: Seconds,
  o: HandSeparationOptions,
): number {
  const dt = Math.max(0, nowSec - state.lastSec);
  const urgency = 1 / (1 + dt / o.movementTimeConstantSec);
  const octaves = Math.abs(target - state.center) / 12;
  return o.movementWeight * octaves * octaves * urgency;
}

function argmin(values: readonly number[]): number {
  let best = 0;
  for (let i = 1; i < values.length; i++) {
    if (values[i]! < values[best]!) best = i;
  }
  return best;
}
