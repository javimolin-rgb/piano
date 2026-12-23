/**
 * Emparejado entre lo que la partitura espera y lo que el usuario toca.
 *
 * Es la pieza de la que depende la sensacion de "la app me entiende". Tiene que
 * resolver cuatro problemas a la vez:
 *
 * 1. Un acorde no se toca a la vez. Un humano reparte las notas de un acorde a
 *    lo largo de 30-80 ms, y el detector por microfono anade su propia latencia
 *    de analisis. El acorde se acepta como un conjunto, sin exigir orden.
 * 2. Hay latencia de entrada. Entre que la cuerda suena y el detector lo
 *    afirma pasan decenas de ms. Esa latencia se mide una vez en la
 *    calibracion y se resta de cada marca de tiempo, en vez de ensanchar las
 *    ventanas (ensanchar las ventanas empeora la deteccion de notas rapidas).
 * 3. Hay notas espurias. El microfono oye armonicos, resonancia del pedal y
 *    ruido. Se filtran por confianza y por pertenencia a la partitura.
 * 4. Las notas repetidas necesitan reataque. Si el evento siguiente repite una
 *    nota que ya esta sonando, no vale con que siga sonando: hace falta un
 *    ataque nuevo.
 */

import { NoteJudgement, type Midi, type PlayedNote, type Seconds } from "./types.js";

/** Calidad temporal de un acierto. */
export enum TimingGrade {
  Perfect = "perfect",
  Great = "great",
  Good = "good",
  Late = "late",
  Miss = "miss",
}

/**
 * Ventanas de tolerancia temporal, en milisegundos, medidas tras compensar la
 * latencia de entrada.
 *
 * Los valores por defecto son deliberadamente mas anchos que los de un juego de
 * ritmo: aqui el objetivo es aprender la pieza, no clavar el tempo. La ventana
 * de acierto total (+-250 ms) es aproximadamente una corchea a 120 bpm, de modo
 * que a tempo de estudio una nota no se confunde nunca con la siguiente.
 */
export interface TimingWindows {
  perfectMs: number;
  greatMs: number;
  goodMs: number;
  /** Mas alla de esto, la nota se considera fallada. */
  missMs: number;
}

export const DEFAULT_TIMING_WINDOWS: TimingWindows = {
  perfectMs: 50,
  greatMs: 90,
  goodMs: 150,
  missMs: 250,
};

/**
 * Escala las ventanas con el tempo de practica.
 *
 * A mitad de velocidad las notas estan al doble de distancia, asi que las
 * ventanas pueden crecer sin riesgo de ambiguedad; a velocidad alta deben
 * estrecharse o una nota invadiria a la siguiente. El factor se limita a
 * [0.5, 2] para que a velocidades extremas las ventanas sigan siendo humanas.
 */
export function scaleWindows(windows: TimingWindows, speed: number): TimingWindows {
  const factor = Math.min(2, Math.max(0.5, 1 / Math.max(0.05, speed)));
  return {
    perfectMs: windows.perfectMs * factor,
    greatMs: windows.greatMs * factor,
    goodMs: windows.goodMs * factor,
    missMs: windows.missMs * factor,
  };
}

/** Clasifica una desviacion temporal (positiva = tarde). */
export function judgeTiming(deltaMs: number, windows: TimingWindows = DEFAULT_TIMING_WINDOWS): TimingGrade {
  const d = Math.abs(deltaMs);
  if (d <= windows.perfectMs) return TimingGrade.Perfect;
  if (d <= windows.greatMs) return TimingGrade.Great;
  if (d <= windows.goodMs) return TimingGrade.Good;
  if (d <= windows.missMs) return TimingGrade.Late;
  return TimingGrade.Miss;
}

export interface MatcherOptions {
  /**
   * Latencia de entrada en milisegundos, medida en la calibracion. Se resta de
   * la marca de tiempo de cada nota tocada.
   */
  inputLatencyMs: number;
  /**
   * Confianza minima para aceptar una nota del detector. Por debajo, se
   * descarta en silencio (ni acierto ni nota extra): es ruido.
   */
  minConfidence: number;
  /**
   * Si es true, una nota en otra octava cuenta como acierto. Util para teclados
   * de 49 teclas o para principiantes; por defecto desactivado, porque
   * enmascara errores reales.
   */
  acceptOctaveEquivalents: boolean;
  /**
   * Cuantas notas del acorde hacen falta para darlo por bueno. 1.0 = todas.
   * Bajarlo deja avanzar con acordes incompletos.
   */
  chordCompletionRatio: number;
  /**
   * Ventana, en segundos, durante la cual una nota tocada antes de que el
   * evento se active queda guardada y se aplica al activarse. Absorbe al
   * usuario que se adelanta un poco al cursor.
   */
  prefireWindowSec: Seconds;
}

export const DEFAULT_MATCHER_OPTIONS: MatcherOptions = {
  inputLatencyMs: 0,
  minConfidence: 0.5,
  acceptOctaveEquivalents: false,
  chordCompletionRatio: 1,
  prefireWindowSec: 0.35,
};

/** Resultado de ofrecer una nota tocada al emparejador. */
export interface MatchOutcome {
  judgement: NoteJudgement;
  /** Altura esperada que ha quedado satisfecha, si alguna. */
  matchedMidi?: Midi;
  /** Desviacion temporal en ms respecto al ataque esperado (positiva = tarde). */
  deltaMs?: number;
  grade?: TimingGrade;
  /** True si con esta nota el evento queda completo. */
  completesEvent: boolean;
}

/**
 * Empareja las notas tocadas contra un unico evento de la partitura.
 *
 * El objeto es de un solo uso: se crea al activarse el evento y se descarta al
 * completarse. El motor de practica mantiene uno vivo por evento.
 */
export class EventMatcher {
  readonly expected: ReadonlySet<Midi>;
  readonly expectedAtSec: Seconds;

  private readonly options: MatcherOptions;
  private readonly windows: TimingWindows;
  private readonly satisfied = new Map<Midi, { deltaMs: number; grade: TimingGrade }>();
  private readonly extras: PlayedNote[] = [];

  constructor(
    expected: readonly Midi[],
    expectedAtSec: Seconds,
    options: Partial<MatcherOptions> = {},
    windows: TimingWindows = DEFAULT_TIMING_WINDOWS,
  ) {
    this.expected = new Set(expected);
    this.expectedAtSec = expectedAtSec;
    this.options = { ...DEFAULT_MATCHER_OPTIONS, ...options };
    this.windows = windows;
  }

  /** Cuantas notas hacen falta para dar el evento por completo. */
  get requiredCount(): number {
    return Math.max(
      1,
      Math.ceil(this.expected.size * this.options.chordCompletionRatio),
    );
  }

  get isComplete(): boolean {
    return this.satisfied.size >= this.requiredCount;
  }

  /** Alturas aun pendientes. El piano roll las resalta. */
  get pending(): Midi[] {
    return [...this.expected].filter((m) => !this.satisfied.has(m));
  }

  get extraNotes(): readonly PlayedNote[] {
    return this.extras;
  }

  /**
   * Busca que altura esperada satisface una nota tocada.
   *
   * La coincidencia exacta siempre gana. Solo si no hay ninguna y la opcion
   * esta activa se prueba la equivalencia de octava, de modo que tocar el Do
   * correcto nunca se atribuye a un Do de otra octava que tambien se esperaba.
   */
  private resolve(midi: Midi): Midi | null {
    if (this.expected.has(midi) && !this.satisfied.has(midi)) return midi;
    if (!this.options.acceptOctaveEquivalents) return null;
    for (const e of this.expected) {
      if (this.satisfied.has(e)) continue;
      if (((e - midi) % 12 + 12) % 12 === 0) return e;
    }
    return null;
  }

  /**
   * Ofrece una nota tocada.
   *
   * Las notas por debajo del umbral de confianza se descartan sin contarse como
   * error: en el microfono son ruido, y penalizarlas haria que una sala viva
   * arruinara la puntuacion.
   */
  offer(note: PlayedNote): MatchOutcome {
    if (note.confidence < this.options.minConfidence) {
      return { judgement: NoteJudgement.Pending, completesEvent: false };
    }

    const correctedSec = note.timeSec - this.options.inputLatencyMs / 1000;
    const deltaMs = (correctedSec - this.expectedAtSec) * 1000;
    const target = this.resolve(note.midi);

    if (target === null) {
      this.extras.push(note);
      return { judgement: NoteJudgement.Extra, completesEvent: false, deltaMs };
    }

    const grade = judgeTiming(deltaMs, this.windows);
    this.satisfied.set(target, { deltaMs, grade });
    return {
      judgement: grade === TimingGrade.Miss ? NoteJudgement.Late : NoteJudgement.Hit,
      matchedMidi: target,
      deltaMs,
      grade,
      completesEvent: this.isComplete,
    };
  }

  /** Desviacion media de las notas acertadas, en ms. Alimenta el feedback. */
  meanDeltaMs(): number {
    if (this.satisfied.size === 0) return 0;
    let sum = 0;
    for (const v of this.satisfied.values()) sum += v.deltaMs;
    return sum / this.satisfied.size;
  }

  /** Grado del evento completo: el peor de sus notas. */
  eventGrade(): TimingGrade {
    const order = [
      TimingGrade.Perfect,
      TimingGrade.Great,
      TimingGrade.Good,
      TimingGrade.Late,
      TimingGrade.Miss,
    ];
    let worst = 0;
    for (const v of this.satisfied.values()) {
      worst = Math.max(worst, order.indexOf(v.grade));
    }
    return order[worst]!;
  }
}

/**
 * Filtro de reataque para notas repetidas.
 *
 * Mantiene que alturas estan sonando ahora mismo. Si un evento pide una altura
 * que ya esta sonando, no se da por satisfecha hasta que llegue un ataque
 * nuevo. Sin esto, una nota ligada o el pedal de resonancia "tocarian sola" la
 * repeticion y el modo espera saltaria eventos que el usuario no ha tocado.
 */
export class SustainTracker {
  private readonly sounding = new Set<Midi>();

  noteOn(midi: Midi): void {
    this.sounding.add(midi);
  }

  noteOff(midi: Midi): void {
    this.sounding.delete(midi);
  }

  isSounding(midi: Midi): boolean {
    return this.sounding.has(midi);
  }

  reset(): void {
    this.sounding.clear();
  }
}
