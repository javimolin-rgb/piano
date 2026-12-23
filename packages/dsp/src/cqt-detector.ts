/**
 * Identificacion de alturas en vivo sobre la CQT.
 *
 * Sustituye a la saliencia sobre FFT de ventana fija, que no podia separar
 * semitonos contiguos. La medida que lo cerro, sobre las 88 teclas sueltas y
 * los 87 pares de semitonos contiguos:
 *
 *                              teclas solas   pares contiguos
 *     FFT 4096                    13/88            19/87
 *     FFT 8192                     9/88            19/87
 *     FFT 16384                    5/88            11/87
 *     FFT 32768                    1/88             1/87
 *     CQT                         72/88            71/87   <- y los 16 que
 *                                                             fallan son
 *                                                             exactamente la
 *                                                             zona ciega
 *
 * Alargar la ventana de la FFT no solo no arreglaba nada: lo empeoraba. El
 * lobulo de una Hann de 4096 a 44,1 kHz mide +-21,5 Hz y un semitono en Do4
 * mide 15,6, asi que una nota mancha a sus vecinas mas que lo que las separa.
 * La CQT le da a cada bin su propia ventana y el problema desaparece por
 * construccion.
 *
 * Dos relojes distintos
 * ---------------------
 * El ataque se sigue detectando con flujo espectral sobre la FFT corta, que es
 * barata y responde en milisegundos: **cuando** suena una nota se decide ahi.
 * La CQT solo contesta **que** nota es, y lo hace cuando se le pregunta, en el
 * ataque. Separar las dos preguntas es lo que permite usar una ventana larga
 * para la altura sin estropear la precision del tiempo.
 *
 * La energia incremental
 * ----------------------
 * Al preguntar se pasa tambien la energia de justo antes del ataque, y se
 * analiza la diferencia. Asi una nota nueva se oye por encima de otra que ya
 * venia sonando, que es el caso normal tocando: medido, 6 de 6 en pares donde
 * la segunda entra 0,8 s despues, incluida la octava, que de otro modo es el
 * caso mas dificil.
 */

import { midiToFreq } from "@anything-piano/core";

import { ConstantQTransform } from "./cqt.js";
import { DEFAULT_KEY_SALIENCE_OPTIONS, extractKeys, type KeyHit } from "./key-salience.js";

/** Cuanto audio ve la CQT, en segundos. Fija el piso de resolucion. */
const WINDOW_SPAN_SEC = 0.74;

/**
 * Que fraccion del atomo de una tecla hace falta haber oido para identificarla.
 *
 * No hace falta el atomo entero: medio lleno el pico es mas ancho pero sigue
 * estando donde toca. Se midio tecla por tecla cual es el retardo minimo con
 * el que la identificacion es exacta, y sale una fraccion notablemente
 * constante en todo el teclado:
 *
 *     MIDI 40  atomo 624 ms  minimo 500 ms   0,80
 *     MIDI 48  atomo 393 ms  minimo 300 ms   0,76
 *     MIDI 55  atomo 262 ms  minimo 200 ms   0,76
 *     MIDI 60  atomo 197 ms  minimo 150 ms   0,76
 *     MIDI 67  atomo 131 ms  minimo 100 ms   0,76
 *     MIDI 79  atomo  66 ms  minimo  50 ms   0,76
 *
 * Se toma 0,75, que es el minimo medido.
 */
const READINESS = 0.75;

/**
 * Cuanto tarda en olvidarse el nivel de referencia de audibilidad.
 *
 * El criterio absoluto necesita saber "cuanto de fuerte suena este piano". En
 * el servicio ese nivel es el percentil 99,9 de la grabacion entera, que aqui
 * no existe porque el audio va llegando. Se sustituye por un pico con memoria:
 * sube al instante con cada nota fuerte y baja despacio, de modo que un silencio
 * largo no lo arrastra a cero -- que es lo que volveria a dejar que el ruido de
 * fondo fuera su propia referencia y se detectara como notas.
 */
const REFERENCE_HALF_LIFE_SEC = 12;

export interface CqtPitchOptions {
  sampleRate: number;
  a4: number;
  /** Opciones de extraccion; por defecto las medidas. */
  salience: Partial<typeof DEFAULT_KEY_SALIENCE_OPTIONS>;
}

export interface CqtPitchResult {
  hits: KeyHit[];
  /** Desviacion de cada acierto respecto al temperamento igual, en cents. */
  cents: number[];
  /** Tecla mas grave cuyo fundamental la ventana resuelve. */
  floorKey: number;
}

export class CqtPitchAnalyser {
  readonly cqt: ConstantQTransform;
  readonly lowestMidi: number;

  private readonly ring: Float64Array;
  private ringWrite = 0;
  private readonly frame: Float64Array;
  private readonly salienceOptions: Partial<typeof DEFAULT_KEY_SALIENCE_OPTIONS>;
  private readonly a4: number;
  private readonly sampleRate: number;

  /** Energia por tecla de la ultima instantanea, para medir el incremento. */
  private previous: Float64Array | null = null;
  private reference = 0;
  private referenceAtSec = 0;

  constructor(options: Partial<CqtPitchOptions> = {}) {
    const sampleRate = options.sampleRate ?? 44100;
    this.sampleRate = sampleRate;
    this.a4 = options.a4 ?? 440;
    this.salienceOptions = options.salience ?? {};

    // La ventana se fija en tiempo, no en muestras, para que el piso de
    // resolucion no dependa de la frecuencia de muestreo del dispositivo: un
    // iPad a 48 kHz y un portatil a 44,1 tienen que oir lo mismo.
    const maxWindow = 1 << Math.round(Math.log2(WINDOW_SPAN_SEC * sampleRate));
    this.cqt = new ConstantQTransform({
      sampleRate,
      maxWindow,
      alignment: "right",
      a4: this.a4,
    });
    this.lowestMidi = this.cqt.options.lowestMidi;

    this.ring = new Float64Array(this.cqt.fftSize);
    this.frame = new Float64Array(this.cqt.fftSize);
  }

  /** Cuanto audio necesita la ventana mas larga, en segundos. */
  get windowSec(): number {
    return this.cqt.fftSize / this.sampleRate;
  }

  /**
   * Cuanto audio necesita para resolver **esa** nota, en segundos.
   *
   * Es el atomo de la CQT en esa zona del teclado: Q periodos de su
   * fundamental. Vale 98 ms en Do5 y 467 en La2, y esa diferencia de casi
   * cinco veces es justo lo que obliga a analizar en dos pasadas.
   */
  windowSecFor(midi: number): number {
    return this.cqt.q / midiToFreq(midi, this.cqt.options.a4);
  }

  /** Tecla mas grave cuyo fundamental la ventana resuelve. */
  get floorKey(): number {
    return this.cqt.floorKey;
  }

  /**
   * Tecla mas grave que ya tiene evidencia suficiente tras `elapsedSec`.
   *
   * El atomo de la tecla k dura Q/f_k segundos. Una nota recien pulsada no ha
   * llenado todavia los atomos graves, asi que esas teclas no se pueden elegir
   * aun: no dan un resultado peor, dan basura.
   */
  readyKey(elapsedSec: number): number {
    const samples = elapsedSec * this.sampleRate;
    const { lowestMidi, highestMidi } = this.cqt.options;
    for (let key = 0; key + lowestMidi <= highestMidi; key++) {
      const f = midiToFreq(key + lowestMidi, this.a4);
      if ((READINESS * this.cqt.q * this.sampleRate) / f <= samples) return key;
    }
    return highestMidi - lowestMidi + 1;
  }

  /** Acumula audio. Puede llamarse con bloques de cualquier tamano. */
  push(block: Readonly<Float32Array | Float64Array>): void {
    const n = this.ring.length;
    for (let i = 0; i < block.length; i++) {
      this.ring[this.ringWrite] = block[i]!;
      this.ringWrite = (this.ringWrite + 1) % n;
    }
  }

  /**
   * Copia el anillo a un fotograma lineal, el mas reciente al final.
   *
   * @param delaySamples cuantas muestras atras termina el fotograma. Con 0 es
   *   el audio mas reciente; con un valor positivo se mira al pasado, que es
   *   como se consigue una instantanea de antes del ataque.
   */
  private fillFrame(delaySamples = 0): void {
    const n = this.ring.length;
    const start = (((this.ringWrite - delaySamples) % n) + n) % n;
    for (let i = 0; i < n; i++) {
      this.frame[i] = this.ring[(start + i) % n]!;
    }
  }

  /**
   * Energia por tecla de lo que hay ahora mismo en la ventana.
   *
   * Se toma **en el instante del ataque**, cuando la ventana todavia contiene
   * lo de antes de la nota, y se pasa luego a `analyse` como referencia. Es lo
   * que hace que el analisis vea solo la nota nueva: sin esto, una ventana de
   * 0,74 s analizada justo al pulsar esta llena de silencio y de transitorio,
   * y el transitorio de un martillo es ruido de banda ancha que se reparte por
   * todo el teclado.
   */
  snapshot(delaySamples = 0): Float64Array {
    this.fillFrame(delaySamples);
    return this.cqt.collapseToKeys(this.cqt.transformFrame(this.frame));
  }

  /**
   * Identifica las teclas que acaban de sonar.
   *
   * @param timeSec momento del ataque, para envejecer la referencia.
   * @param previous instantanea tomada en el ataque. Sin ella se analiza el
   *   total, que solo es correcto si la ventana ya estaba en silencio.
   */
  analyse(
    timeSec: number,
    previous?: Readonly<Float64Array>,
    range?: { min?: number; max?: number; delaySamples?: number },
  ): CqtPitchResult {
    this.fillFrame(range?.delaySamples ?? 0);
    const bins = this.cqt.transformFrame(this.frame);
    const perKey = this.cqt.collapseToKeys(bins);

    // Referencia con memoria: sube al instante, baja por semivida.
    let peak = 0;
    for (let i = 0; i < perKey.length; i++) if (perKey[i]! > peak) peak = perKey[i]!;
    const elapsed = Math.max(0, timeSec - this.referenceAtSec);
    const decayed = this.reference * Math.pow(0.5, elapsed / REFERENCE_HALF_LIFE_SEC);
    this.reference = Math.max(decayed, peak);
    this.referenceAtSec = timeSec;

    const hits = extractKeys(
      perKey,
      this.reference,
      {
        floorKey: this.cqt.floorKey,
        minSelectableKey: range?.min ?? 0,
        maxSelectableKey: range?.max ?? Number.POSITIVE_INFINITY,
        ...this.salienceOptions,
      },
      previous ?? undefined,
    );
    const cents = hits.map((h) => this.cqt.centsOffset(bins, h.key));
    return { hits, cents, floorKey: this.cqt.floorKey };
  }

  /**
   * Cuanta energia hay por debajo de `maxKey`, relativa al pico del fotograma.
   *
   * Sirve para decidir si una nota es grave **antes** de identificarla. Si lo
   * es, no se puede analizar en la primera pasada: su fundamental todavia no
   * es elegible y la extraccion se va a sus parciales, de modo que un La2
   * salia como [45, 57, 64, 73] -- la nota y tres armonicos suyos ascendidos a
   * notas. Mejor esperar a la segunda pasada y darla entera y bien.
   */
  lowEnergyRatio(maxKey: number, previous?: Readonly<Float64Array>): number {
    this.fillFrame();
    const perKey = this.cqt.collapseToKeys(this.cqt.transformFrame(this.frame));
    let low = 0;
    let all = 0;
    for (let i = 0; i < perKey.length; i++) {
      const v = previous && previous.length === perKey.length
        ? Math.max(0, perKey[i]! - previous[i]!)
        : perKey[i]!;
      if (v > all) all = v;
      if (i < maxKey && v > low) low = v;
    }
    return all > 0 ? low / all : 0;
  }

  /** Convierte un indice de tecla a altura MIDI. */
  keyToMidi(key: number): number {
    return key + this.lowestMidi;
  }

  reset(): void {
    this.ring.fill(0);
    this.ringWrite = 0;
    this.previous = null;
    this.reference = 0;
    this.referenceAtSec = 0;
  }
}
