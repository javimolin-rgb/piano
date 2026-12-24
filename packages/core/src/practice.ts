/**
 * Motor de practica: el reloj, el modo espera y la puntuacion.
 *
 * El motor es una maquina de estados pura. No toca audio ni DOM: recibe pulsos
 * de reloj y notas tocadas, y devuelve el estado que la interfaz debe dibujar.
 * Eso permite simular una sesion completa en un test, sin micro ni teclado.
 *
 * Dos relojes
 * -----------
 * Hay que distinguir dos tiempos y no mezclarlos nunca:
 *
 *   - tiempo de sesion: el del reloj real, el que avanza cuando el usuario mira
 *     la pantalla. Es el que llega en `tick`.
 *   - tiempo de cancion: la posicion dentro de la pieza. Avanza a `speed` veces
 *     el tiempo de sesion, y en modo espera se congela.
 *
 * La conversion es
 *
 *     d(cancion) = d(sesion) * speed      si no esta esperando
 *     d(cancion) = 0                      si esta esperando
 *
 * Modo espera
 * -----------
 * El cursor avanza hasta el ataque del siguiente evento y ahi se detiene. No
 * reanuda hasta que el emparejador da el evento por completo. Mientras espera,
 * el tiempo de cancion no corre, asi que la pieza no se "escapa" por mucho que
 * el usuario tarde: justo lo que hace falta para aprender un pasaje.
 *
 * Las notas que el usuario toca un poco antes de que el cursor llegue al evento
 * no se tiran: se guardan en un buffer de preataque y se aplican al activarse
 * el evento. Sin eso, el usuario que se adelanta 80 ms recibe un "nota
 * incorrecta" por tocar justo lo que tocaba.
 */

import {
  DEFAULT_MATCHER_OPTIONS,
  DEFAULT_TIMING_WINDOWS,
  EventMatcher,
  SustainTracker,
  TimingGrade,
  scaleWindows,
  type MatcherOptions,
  type TimingWindows,
} from "./matcher.js";
import {
  Difficulty,
  Hand,
  HandFilter,
  NoteJudgement,
  PracticeMode,
  type Midi,
  type PlayedNote,
  type ScoreNote,
  type Seconds,
  type Song,
} from "./types.js";

export interface PracticeOptions {
  mode: PracticeMode;
  handFilter: HandFilter;
  /** Multiplicador de tempo. 1.0 = tempo original. */
  speed: number;
  difficulty: Difficulty;
  /** Seccion a practicar, o null para la cancion entera. */
  sectionIndex: number | null;
  /**
   * Veces que hay que tocar la seccion antes de darla por hecha.
   *
   * Aprender una frase es repetirla, no tocarla una vez: el producto que se
   * recrea hace tres pasadas por seccion antes de pasar a la siguiente. Vive
   * en el motor y no en la pantalla porque el final de una pasada lo sabe el
   * motor -- y ahi se puede medir.
   */
  repetitions: number;
  /** Repetir sin fin al terminar las repeticiones pedidas. */
  loop: boolean;
  /** Cuenta atras antes de empezar, en negras. */
  countInBeats: number;
  matcher: Partial<MatcherOptions>;
  windows: TimingWindows;
}

export const DEFAULT_PRACTICE_OPTIONS: PracticeOptions = {
  mode: PracticeMode.Wait,
  handFilter: HandFilter.Both,
  speed: 1,
  difficulty: Difficulty.Original,
  sectionIndex: null,
  repetitions: 1,
  loop: false,
  countInBeats: 4,
  matcher: {},
  windows: DEFAULT_TIMING_WINDOWS,
};

/** Estadisticas acumuladas de la sesion. */
export interface PracticeStats {
  notesExpected: number;
  notesHit: number;
  notesMissed: number;
  notesExtra: number;
  /** Reparto de aciertos por calidad temporal. */
  grades: Record<TimingGrade, number>;
  /** Desviacion media con signo, en ms. Negativa = el usuario se adelanta. */
  meanDeltaMs: number;
  /** Eventos completados. */
  eventsCompleted: number;
}

function emptyStats(): PracticeStats {
  return {
    notesExpected: 0,
    notesHit: 0,
    notesMissed: 0,
    notesExtra: 0,
    grades: {
      [TimingGrade.Perfect]: 0,
      [TimingGrade.Great]: 0,
      [TimingGrade.Good]: 0,
      [TimingGrade.Late]: 0,
      [TimingGrade.Miss]: 0,
    },
    meanDeltaMs: 0,
    eventsCompleted: 0,
  };
}

/** Lo que la interfaz necesita para pintar un fotograma. */
export interface PracticeState {
  /** Posicion dentro de la cancion, en segundos de la pieza. */
  songTimeSec: Seconds;
  /** True si el cursor esta congelado esperando al usuario. */
  isWaiting: boolean;
  /** Indice del evento activo, o null si ya termino. */
  currentEventIndex: number | null;
  /** Alturas que faltan del evento activo. Se resaltan en el teclado. */
  pendingMidis: Midi[];
  /** Alturas del evento activo ya tocadas. */
  satisfiedMidis: Midi[];
  /** Pasadas completas de la seccion. Va de 0 a `repetitions`. */
  repetitionsDone: number;
  finished: boolean;
  stats: PracticeStats;
  /** Veredicto por id de nota, para colorear el piano roll. */
  judgements: ReadonlyMap<number, NoteJudgement>;
}

/** Evento ya resuelto a la lista de notas que el usuario debe tocar. */
interface ExpectedEvent {
  eventIndex: number;
  startSec: Seconds;
  notes: ScoreNote[];
}

export class PracticeEngine {
  private readonly song: Song;
  private options: PracticeOptions;
  private expectedEvents: ExpectedEvent[];
  private readonly windows: TimingWindows;

  private songTimeSec: Seconds;
  private endSec: Seconds;
  private lastSessionSec: Seconds | null = null;

  private cursor = 0;
  private matcherForCursor: EventMatcher | null = null;
  private waiting = false;
  private readonly sustain = new SustainTracker();
  /** Notas tocadas antes de que su evento se activara. */
  private prefire: PlayedNote[] = [];

  private stats = emptyStats();
  private deltaSum = 0;
  private deltaCount = 0;
  private readonly judgements = new Map<number, NoteJudgement>();
  /**
   * Pasadas ya cerradas con un reinicio. La pasada en curso no esta aqui: se
   * cuenta aparte mirando el cursor, para que una seccion terminada cuente
   * como hecha en el mismo instante en que se toca su ultima nota, sin
   * esperar a que el reloj pase del final.
   */
  private pasadasPrevias = 0;

  constructor(song: Song, options: Partial<PracticeOptions> = {}) {
    this.song = song;
    this.options = { ...DEFAULT_PRACTICE_OPTIONS, ...options };
    this.windows = scaleWindows(this.options.windows, this.options.speed);

    const section =
      this.options.sectionIndex === null
        ? null
        : (song.sections[this.options.sectionIndex] ?? null);
    const rangeStart = section ? section.startSec : 0;
    const rangeEnd = section ? section.endSec : song.durationSec;

    this.expectedEvents = buildExpectedEvents(song, this.options, rangeStart, rangeEnd);
    this.stats.notesExpected = this.expectedEvents.reduce((s, e) => s + e.notes.length, 0);

    // La cuenta atras se traduce a segundos con el tempo de la pieza.
    const beatSec = 60 / song.tempoBpm;
    this.songTimeSec = rangeStart - this.options.countInBeats * beatSec;
    this.endSec = rangeEnd;
  }

  /** Notas que el motor debe sonar por su cuenta (la mano que no se practica). */
  get accompanimentNotes(): ScoreNote[] {
    if (this.options.handFilter === HandFilter.Both) return [];
    const silent =
      this.options.handFilter === HandFilter.LeftOnly ? Hand.Right : Hand.Left;
    return this.song.notes.filter(
      (n) => n.hand === silent && survivesDifficulty(n, this.options.difficulty),
    );
  }

  /**
   * Avanza el reloj.
   *
   * @param sessionSec tiempo real transcurrido desde el inicio, en segundos.
   */
  tick(sessionSec: Seconds): PracticeState {
    if (this.lastSessionSec === null) {
      this.lastSessionSec = sessionSec;
      this.arm();
      return this.snapshot();
    }

    const dtSession = Math.max(0, sessionSec - this.lastSessionSec);
    this.lastSessionSec = sessionSec;

    if (!this.waiting) {
      const next = this.songTimeSec + dtSession * this.options.speed;
      // El cursor no sobrepasa el ataque del evento pendiente: se detiene justo
      // encima para que el usuario vea la nota en la linea de impacto.
      const gate = this.options.mode === PracticeMode.Wait ? this.nextEventStart() : null;
      this.songTimeSec = gate !== null ? Math.min(next, gate) : next;
    }

    this.arm();

    if (this.options.mode === PracticeMode.Follow) this.expireLateEvents();

    if (this.songTimeSec >= this.endSec && this.cursor >= this.expectedEvents.length) {
      const hechas = this.contarPasadas();
      if (hechas < this.options.repetitions) {
        this.pasadasPrevias = hechas;
        this.restart();
      } else if (this.options.loop) {
        // En bucle, al completar la tanda se empieza a contar otra vez: el
        // bucle es "sigue repitiendo", no "repite tres veces y para".
        this.pasadasPrevias = 0;
        this.restart();
      }
    }

    return this.snapshot();
  }

  /** Ataque de nota, venga del micro, de MIDI o del teclado en pantalla. */
  noteOn(note: PlayedNote): PracticeState {
    this.sustain.noteOn(note.midi);

    if (this.options.mode === PracticeMode.Listen) return this.snapshot();

    const matcher = this.matcherForCursor;
    if (!matcher) {
      // Aun no hay evento activo: puede ser un preataque legitimo.
      const nextStart = this.nextEventStart();
      const prefireWindow =
        this.options.matcher.prefireWindowSec ?? DEFAULT_MATCHER_OPTIONS.prefireWindowSec;
      if (nextStart !== null && nextStart - this.songTimeSec <= prefireWindow) {
        this.prefire.push(note);
      }
      return this.snapshot();
    }

    this.applyToMatcher(matcher, note);
    return this.snapshot();
  }

  noteOff(midi: Midi): void {
    this.sustain.noteOff(midi);
  }

  get state(): PracticeState {
    return this.snapshot();
  }

  /** Cambia opciones en caliente (velocidad, mano, modo). */
  /**
   * Cambia opciones en caliente.
   *
   * Hay dos clases de opcion y confundirlas costaba caro. La velocidad, el
   * modo o el bucle solo cambian *como* se toca lo que ya esta preparado: con
   * guardarlas basta. La seccion, la dificultad y la mano cambian **que notas
   * se esperan**, y esa lista se calcula una vez. Guardarlas sin mas dejaba
   * al motor pidiendo las notas de antes: elegir otra parte parecia funcionar
   * -- la pantalla cambiaba -- y el motor seguia en la anterior.
   */
  setOptions(patch: Partial<PracticeOptions>): void {
    const antes = this.options;
    this.options = { ...antes, ...patch };

    const cambioSeccion =
      patch.sectionIndex !== undefined && patch.sectionIndex !== antes.sectionIndex;
    const cambioEstructura =
      cambioSeccion ||
      (patch.difficulty !== undefined && patch.difficulty !== antes.difficulty) ||
      (patch.handFilter !== undefined && patch.handFilter !== antes.handFilter);
    if (cambioEstructura) this.reconstruir(cambioSeccion);
  }

  /** Rehace la lista de notas esperadas tras un cambio de estructura. */
  private reconstruir(cambioSeccion: boolean): void {
    const section =
      this.options.sectionIndex === null
        ? null
        : (this.song.sections[this.options.sectionIndex] ?? null);
    const rangeStart = section ? section.startSec : 0;
    const rangeEnd = section ? section.endSec : this.song.durationSec;

    this.expectedEvents = buildExpectedEvents(this.song, this.options, rangeStart, rangeEnd);
    this.endSec = rangeEnd;

    if (cambioSeccion) {
      // Otra parte es otro ejercicio: el reloj va a su principio, las vueltas
      // vuelven a cero y la puntuacion empieza de nuevo, porque la que habia
      // era de lo anterior y mezclarlas no mide nada.
      this.songTimeSec = rangeStart;
      this.pasadasPrevias = 0;
      this.stats = emptyStats();
      this.deltaSum = 0;
      this.deltaCount = 0;
    }
    this.stats.notesExpected = this.expectedEvents.reduce((s, e) => s + e.notes.length, 0);

    // El cursor se recoloca en el primer evento que aun no ha pasado: quien
    // baja la dificultad a mitad de un pasaje sigue donde estaba.
    const i = this.expectedEvents.findIndex((e) => e.startSec >= this.songTimeSec);
    this.cursor = i < 0 ? this.expectedEvents.length : i;
    this.matcherForCursor = null;
    this.waiting = false;
    this.prefire = [];
    this.judgements.clear();
  }

  // ------------------------------------------------------------------

  private applyToMatcher(matcher: EventMatcher, note: PlayedNote): void {
    const outcome = matcher.offer(note);

    switch (outcome.judgement) {
      case NoteJudgement.Hit:
      case NoteJudgement.Late: {
        // En modo espera no se mide el tiempo, y no es una omision: el cursor
        // esta detenido esperando *a esta nota*, asi que la desviacion que se
        // mediria no es un retraso ritmico sino lo que el alumno ha tardado en
        // pensar. Contarla llenaria el marcador de "te retrasas 3 segundos"
        // justo en el modo que existe para quitar la prisa, y animaria a correr
        // precisamente a quien eligio no correr.
        //
        // Por eso el acierto se anota como perfecto y la desviacion no entra en
        // la media. Las notas que el alumno adelanta al buffer de preataque
        // tampoco: su desviacion se mide contra un cursor que todavia no habia
        // llegado, asi que tampoco dice nada del ritmo.
        const untimed = this.options.mode === PracticeMode.Wait;
        if (untimed) {
          this.stats.grades[TimingGrade.Perfect] += 1;
        } else {
          if (outcome.grade) this.stats.grades[outcome.grade] += 1;
          if (typeof outcome.deltaMs === "number") {
            this.deltaSum += outcome.deltaMs;
            this.deltaCount += 1;
            this.stats.meanDeltaMs = this.deltaSum / this.deltaCount;
          }
        }
        this.stats.notesHit += 1;
        const ev = this.expectedEvents[this.cursor];
        const hitNote = ev?.notes.find((n) => n.midi === outcome.matchedMidi);
        if (hitNote) this.judgements.set(hitNote.id, outcome.judgement);
        break;
      }
      case NoteJudgement.Extra:
        this.stats.notesExtra += 1;
        break;
      default:
        break;
    }

    if (matcher.isComplete) this.completeCurrentEvent();
  }

  private completeCurrentEvent(): void {
    this.stats.eventsCompleted += 1;
    this.matcherForCursor = null;
    this.cursor += 1;
    this.waiting = false;
    this.arm();
  }

  /**
   * Activa el emparejador del evento que toca, si procede.
   *
   * En modo espera, un evento se activa en cuanto el cursor alcanza su ataque.
   * En modo seguimiento, se activa cuando entra en la ventana de acierto, para
   * que una nota tocada un poco antes de tiempo ya cuente.
   */
  private arm(): void {
    if (this.options.mode === PracticeMode.Listen) return;
    if (this.cursor >= this.expectedEvents.length) {
      this.waiting = false;
      return;
    }

    const ev = this.expectedEvents[this.cursor]!;
    const reached =
      this.options.mode === PracticeMode.Wait
        ? this.songTimeSec >= ev.startSec - 1e-9
        : this.songTimeSec >= ev.startSec - this.windows.missMs / 1000;

    if (!reached) {
      this.waiting = false;
      return;
    }

    if (!this.matcherForCursor) {
      this.matcherForCursor = new EventMatcher(
        ev.notes.map((n) => n.midi),
        ev.startSec,
        this.options.matcher,
        this.windows,
      );

      // Se aplican los preataques guardados, descartando los demasiado viejos.
      const prefireWindow =
        this.options.matcher.prefireWindowSec ?? DEFAULT_MATCHER_OPTIONS.prefireWindowSec;
      const buffered = this.prefire;
      this.prefire = [];
      for (const p of buffered) {
        if (ev.startSec - p.timeSec <= prefireWindow) {
          this.applyToMatcher(this.matcherForCursor!, p);
          if (!this.matcherForCursor) break; // el evento se completo
        }
      }
    }

    this.waiting = this.options.mode === PracticeMode.Wait && this.matcherForCursor !== null;
  }

  /** En modo seguimiento, los eventos cuya ventana paso se dan por fallados. */
  private expireLateEvents(): void {
    while (this.cursor < this.expectedEvents.length) {
      const ev = this.expectedEvents[this.cursor]!;
      if (this.songTimeSec <= ev.startSec + this.windows.missMs / 1000) break;

      const matcher = this.matcherForCursor;
      const satisfied = new Set(
        matcher ? ev.notes.map((n) => n.midi).filter((m) => !matcher.pending.includes(m)) : [],
      );
      for (const n of ev.notes) {
        if (!satisfied.has(n.midi)) {
          this.stats.notesMissed += 1;
          this.stats.grades[TimingGrade.Miss] += 1;
          this.judgements.set(n.id, NoteJudgement.Missed);
        }
      }
      this.matcherForCursor = null;
      this.cursor += 1;
    }
  }

  private nextEventStart(): Seconds | null {
    const ev = this.expectedEvents[this.cursor];
    return ev ? ev.startSec : null;
  }

  private restart(): void {
    const section =
      this.options.sectionIndex === null
        ? null
        : (this.song.sections[this.options.sectionIndex] ?? null);
    this.songTimeSec = section ? section.startSec : 0;
    this.cursor = 0;
    this.matcherForCursor = null;
    this.waiting = false;
    this.prefire = [];
    this.sustain.reset();
    // Los veredictos se borran en cada pasada. Son de *esta* vuelta: si no se
    // limpian, la segunda repeticion empieza con todas las notas ya pintadas
    // de verde y no se ve lo que se acaba de tocar. Las estadisticas, en
    // cambio, se acumulan: la puntuacion es de la sesion entera.
    this.judgements.clear();
  }

  /** Pasadas completas, contando la de ahora si ya se toco su ultimo evento. */
  private contarPasadas(): number {
    const enCurso = this.cursor >= this.expectedEvents.length ? 1 : 0;
    return this.pasadasPrevias + enCurso;
  }

  private snapshot(): PracticeState {
    const matcher = this.matcherForCursor;
    const ev = this.expectedEvents[this.cursor];
    const pendingMidis = matcher ? matcher.pending : (ev?.notes.map((n) => n.midi) ?? []);
    const satisfiedMidis = matcher
      ? ev!.notes.map((n) => n.midi).filter((m) => !matcher.pending.includes(m))
      : [];

    return {
      songTimeSec: this.songTimeSec,
      isWaiting: this.waiting,
      currentEventIndex: ev ? ev.eventIndex : null,
      pendingMidis,
      satisfiedMidis,
      repetitionsDone: this.contarPasadas(),
      finished: this.contarPasadas() >= this.options.repetitions,
      stats: { ...this.stats, grades: { ...this.stats.grades } },
      judgements: new Map(this.judgements),
    };
  }
}

/** True si la nota sobrevive al nivel de arreglo pedido. */
export function survivesDifficulty(note: ScoreNote, level: Difficulty): boolean {
  const rank: Record<Difficulty, number> = {
    [Difficulty.Easy]: 0,
    [Difficulty.Intermediate]: 1,
    [Difficulty.Original]: 2,
  };
  return rank[note.minDifficulty] <= rank[level];
}

/**
 * Resuelve la lista de eventos que el usuario debe tocar, aplicando el filtro
 * de mano, el nivel de arreglo y el rango de la seccion.
 *
 * Los eventos que se quedan sin notas tras filtrar desaparecen: practicando
 * solo la mano derecha, los eventos que solo tenian notas de la izquierda no
 * pueden hacer que el modo espera se quede colgado pidiendo nada.
 */
function buildExpectedEvents(
  song: Song,
  options: PracticeOptions,
  rangeStart: Seconds,
  rangeEnd: Seconds,
): ExpectedEvent[] {
  const wantedHand =
    options.handFilter === HandFilter.LeftOnly
      ? Hand.Left
      : options.handFilter === HandFilter.RightOnly
        ? Hand.Right
        : null;

  const byEvent = new Map<number, ScoreNote[]>();
  for (const n of song.notes) {
    if (n.startSec < rangeStart - 1e-9 || n.startSec >= rangeEnd) continue;
    if (wantedHand !== null && n.hand !== wantedHand) continue;
    if (!survivesDifficulty(n, options.difficulty)) continue;
    const list = byEvent.get(n.eventIndex);
    if (list) list.push(n);
    else byEvent.set(n.eventIndex, [n]);
  }

  return [...byEvent.entries()]
    .map(([eventIndex, notes]) => ({
      eventIndex,
      notes,
      startSec: Math.min(...notes.map((n) => n.startSec)),
    }))
    .sort((a, b) => a.startSec - b.startSec);
}
