/**
 * Modelo de datos canonico de Anything Piano.
 *
 * El pipeline completo es:
 *
 *   fuente (audio / enlace / partitura)
 *        -> TranscriptionResult   (notas crudas, tiempo en segundos)
 *        -> Song                  (notas cuantizadas, manos, digitacion, secciones)
 *        -> PracticeSession        (estado de reproduccion + escucha en vivo)
 *
 * Todo lo que vive en `core` es puro: sin audio, sin red, sin DOM. Eso permite
 * testear el cerebro de la app (separacion de manos, digitacion, modo espera,
 * emparejado de notas) de forma determinista.
 */

/** Numero de nota MIDI. 21 = A0, 108 = C8. El piano son 88 teclas: [21, 108]. */
export type Midi = number;

/** Segundos desde el inicio del audio original. */
export type Seconds = number;

/** Posicion musical en negras (quarter notes) desde el compas 1 tiempo 1. */
export type Beats = number;

export const PIANO_LOWEST_MIDI = 21 as const; // A0
export const PIANO_HIGHEST_MIDI = 108 as const; // C8
export const PIANO_KEY_COUNT = 88 as const;

/** Mano a la que se asigna una nota. */
export enum Hand {
  Left = "left",
  Right = "right",
}

/**
 * Dedo, en la numeracion estandar de piano: 1 = pulgar ... 5 = menique.
 * Es identica en ambas manos (el 1 siempre es el pulgar).
 */
export type Finger = 1 | 2 | 3 | 4 | 5;

/** Que mano(s) debe tocar el usuario en esta sesion. */
export enum HandFilter {
  Both = "both",
  LeftOnly = "left",
  RightOnly = "right",
}

/**
 * Nivel de arreglo. Anything Piano ofrece varias dificultades del mismo tema;
 * no son pistas distintas sino reducciones progresivas de la misma transcripcion.
 */
export enum Difficulty {
  /** Solo la melodia y los bajos fundamentales; acordes reducidos a una nota. */
  Easy = "easy",
  /** Melodia completa + acompanamiento simplificado (hasta 2 notas por mano). */
  Intermediate = "intermediate",
  /** La transcripcion tal cual salio del modelo. */
  Original = "original",
}

/** Como avanza el tiempo durante la practica. */
export enum PracticeMode {
  /**
   * El cursor se detiene en cada evento y no avanza hasta que el usuario toca
   * exactamente las notas esperadas. Es el "wait mode" del producto.
   */
  Wait = "wait",
  /**
   * El tiempo corre siempre; se marca lo acertado y lo fallado pero no se espera.
   * Es el modo evaluacion / "mastery".
   */
  Follow = "follow",
  /** Solo escucha: reproduce sin pedir entrada. */
  Listen = "listen",
}

/** De donde vino la cancion. */
export enum SourceKind {
  AudioUpload = "audio_upload",
  YouTube = "youtube",
  TikTok = "tiktok",
  Instagram = "instagram",
  SheetScan = "sheet_scan",
  Midi = "midi",
  PublicLibrary = "public_library",
}

export interface SongSource {
  kind: SourceKind;
  /** URL original o nombre de archivo. */
  reference: string;
  /**
   * Titulo de la grabacion que se acabo usando, cuando se importo buscando por
   * nombre.
   *
   * En ese caso la grabacion no la eligio el usuario: la eligio el descargador
   * quedandose con el primer resultado. Se guarda con la cancion, no se ensena
   * y se olvida, porque la duda aparece despues: al ver que la partitura no se
   * parece a lo que uno esperaba.
   */
  resolvedTitle?: string;
  /** Duracion del audio fuente en segundos, si se conoce. */
  durationSec?: Seconds;
}

/**
 * Nota cruda tal como sale del modelo de transcripcion: tiempo continuo en
 * segundos, sin cuantizar, sin mano y sin digitacion.
 */
export interface RawNote {
  midi: Midi;
  onsetSec: Seconds;
  offsetSec: Seconds;
  /** Velocity MIDI 1..127 estimada por el modelo. */
  velocity: number;
  /** Confianza del detector de onsets en [0,1]. Se usa para filtrar. */
  confidence: number;
}

/** Resultado directo del servicio de transcripcion, antes de musicalizarlo. */
export interface TranscriptionResult {
  notes: RawNote[];
  /** Tempo estimado en negras por minuto. */
  tempoBpm: number;
  /** Numerador/denominador del compas estimado, p.ej. [4, 4]. */
  timeSignature: [number, number];
  /**
   * Desplazamiento del primer tiempo fuerte respecto al inicio del audio.
   * Todo el grid de compases se construye a partir de aqui.
   */
  downbeatOffsetSec: Seconds;
  /** Tonica estimada (0 = Do) y modo. Se usa para nombres de nota y acordes. */
  keyRoot: number;
  keyIsMinor: boolean;
  /** Pedal de resonancia detectado, como intervalos [inicio, fin] en segundos. */
  sustainPedal: Array<[Seconds, Seconds]>;
  /** Identificador del modelo que produjo esto, para reproducibilidad. */
  model: string;
  /**
   * Titulo de lo que se acabo descargando, cuando se importo buscando por
   * nombre en vez de con un enlace.
   *
   * En ese caso el usuario no eligio la grabacion: la eligio el descargador
   * quedandose con el primer resultado. Decir cual fue es la diferencia entre
   * que pueda comprobarlo y que tenga que adivinarlo si lo transcrito no se
   * parece a lo que esperaba.
   */
  resolvedTitle?: string;
}

/**
 * Nota ya musicalizada: posicion en el grid, mano asignada, dedo sugerido.
 * Es la unidad que dibuja el piano roll y la que el matcher espera escuchar.
 */
export interface ScoreNote {
  /** Identificador estable dentro de la cancion. */
  id: number;
  midi: Midi;
  /** Tiempo real, derivado del grid y del tempo (segundos, velocidad 1.0). */
  startSec: Seconds;
  endSec: Seconds;
  /** Posicion cuantizada en negras. */
  startBeat: Beats;
  durationBeats: Beats;
  velocity: number;
  hand: Hand;
  finger: Finger;
  /** Indice de la seccion de practica a la que pertenece. */
  sectionIndex: number;
  /**
   * Indice del "evento" (grupo simultaneo) dentro de la cancion. Todas las
   * notas de un mismo acorde comparten eventIndex y se esperan juntas.
   */
  eventIndex: number;
  /** Nombre enarmonicamente correcto segun la tonalidad, p.ej. "Fa#4". */
  noteName: string;
  /** La nota sobrevive en este nivel de arreglo o superior. */
  minDifficulty: Difficulty;
}

/**
 * Grupo de notas que el usuario debe tocar a la vez. El motor de practica
 * avanza evento a evento, no nota a nota: asi un acorde de 4 notas es un solo
 * paso y el modo espera no se queda colgado pidiendo un orden concreto.
 */
export interface ScoreEvent {
  index: number;
  startSec: Seconds;
  startBeat: Beats;
  /** Ids de las notas que componen el evento. */
  noteIds: number[];
  /** Etiqueta de acorde si se pudo nombrar, p.ej. "Am7". */
  chordLabel?: string;
}

/**
 * Seccion de practica. El producto trocea la cancion en partes que se aprenden
 * de una en una; cada seccion es musicalmente coherente (frase o compases
 * completos) y tiene su propio progreso.
 */
export interface Section {
  index: number;
  label: string;
  startBeat: Beats;
  endBeat: Beats;
  startSec: Seconds;
  endSec: Seconds;
  /** Numero de compas humano (1-based) donde empieza. */
  startMeasure: number;
  endMeasure: number;
  /** Densidad de notas por negra; alimenta la estimacion de dificultad. */
  noteDensity: number;
  /** Dificultad relativa 0..1 dentro de la cancion. */
  difficultyScore: number;
}

export interface SongMeta {
  id: string;
  title: string;
  artist?: string;
  source: SongSource;
  createdAt: string;
  /** Portada generada o extraida. */
  artworkUrl?: string;
}

/** Cancion lista para practicar. */
export interface Song {
  meta: SongMeta;
  tempoBpm: number;
  timeSignature: [number, number];
  keyRoot: number;
  keyIsMinor: boolean;
  notes: ScoreNote[];
  events: ScoreEvent[];
  sections: Section[];
  /** Rango real usado, para dimensionar el teclado en pantalla. */
  lowestMidi: Midi;
  highestMidi: Midi;
  durationSec: Seconds;
  /** Trazabilidad: que modelo y que version del pipeline generaron esto. */
  provenance: {
    transcriptionModel: string;
    pipelineVersion: string;
  };
}

/** Nota detectada en vivo, venga del microfono o de un teclado MIDI. */
export interface PlayedNote {
  midi: Midi;
  /** Momento de deteccion, en el reloj de la sesion (segundos). */
  timeSec: Seconds;
  /** 1..127. El microfono la estima por energia; MIDI la trae exacta. */
  velocity: number;
  /**
   * Desviacion en cents respecto al temperamento igual de referencia.
   * Solo el microfono la aporta; sirve para avisar de un piano desafinado.
   */
  centsOffset?: number;
  /** Confianza del detector en [0,1]. MIDI siempre es 1. */
  confidence: number;
  source: InputSource;
}

export enum InputSource {
  Midi = "midi",
  Microphone = "microphone",
  /** Teclado en pantalla. */
  Touch = "touch",
}

/** Veredicto del matcher para una nota esperada. */
export enum NoteJudgement {
  Pending = "pending",
  /** Tocada dentro de la ventana y con la altura correcta. */
  Hit = "hit",
  /** El tiempo avanzo sin que se tocara (solo en modo Follow). */
  Missed = "missed",
  /** Tocada pero fuera de la ventana de tiempo permitida. */
  Late = "late",
  /** Nota que no estaba en la partitura. */
  Extra = "extra",
}
