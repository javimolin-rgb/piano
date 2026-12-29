/**
 * Detector de notas en vivo: de muestras de audio a notas tocadas.
 *
 * Es el componente que permite practicar en un piano acustico sin cables. Une
 * las piezas anteriores en una maquina que consume bloques de audio y emite
 * `PlayedNote`, el mismo tipo que produce un teclado MIDI, de modo que el motor
 * de practica no sabe ni le importa de donde vino la nota.
 *
 * Eleccion de los parametros
 * --------------------------
 * Las tres constantes que gobiernan todo son el tamano de ventana, el salto y
 * la frecuencia de muestreo, y estan en tension directa:
 *
 *   - Resolucion en frecuencia = sr / N. A 44100 Hz con N = 4096 son 10.8 Hz.
 *     Eso basta de sobra en el agudo, pero en el extremo grave no: entre La0
 *     (27.5 Hz) y La#0 (29.14 Hz) hay 1.6 Hz, muy por debajo de un bin. Las
 *     notas graves no se identifican por su fundamental sino por su serie
 *     armonica, que esta muy por encima y si se resuelve; es ademas como las
 *     percibe el oido, porque en un piano real el fundamental de las notas mas
 *     graves es debil.
 *   - Latencia = N / sr. Con N = 4096 son 93 ms solo de ventana. Es mucho para
 *     un juego de ritmo pero aceptable aqui, porque se mide en la calibracion y
 *     se resta; lo que el usuario nota es el jitter, no el retardo constante.
 *   - Salto = 512 muestras = 11.6 ms. Fija la resolucion temporal del ataque. Es
 *     mas fino que la ventana "perfecta" del emparejador (50 ms), asi que el
 *     salto no es el que limita la precision.
 *
 * El analisis de altura se dispara en el ataque, no en cada fotograma: es
 * cuando la informacion es mas limpia y evita volver a detectar una nota que
 * simplemente sigue sonando.
 */

import { InputSource, type PlayedNote } from "@anything-piano/core";

import { FFT, hannWindow } from "./fft.js";
import { StreamingOnsetDetector, spectralFlux, type OnsetOptions } from "./onset.js";
import { CqtPitchAnalyser } from "./cqt-detector.js";
import { salienceToConfidence, type ExtractionOptions } from "./polyphonic.js";

export interface DetectorOptions {
  sampleRate: number;
  /** Tamano de la FFT, potencia de dos. */
  fftSize: number;
  /**
   * Cuanto se espera tras el ataque para la segunda pasada, la del grave.
   *
   * El atomo de la CQT de un La2 (110 Hz) dura 467 ms, asi que esa tecla no
   * se puede identificar antes. 0,55 s cubre hasta el Do2 largo y es el tope
   * de lo que se puede esperar sin que el modo espera se sienta pesado. Por
   * debajo queda la zona ciega de la ventana, que se recupera por armonicos.
   */
  bassDelaySec: number;
  /** Salto entre fotogramas, en muestras. */
  hopSize: number;
  /** Referencia de afinacion, en Hz. La calibracion la ajusta al piano real. */
  a4: number;
  /**
   * Retardo tras el ataque antes de analizar la altura, en segundos.
   *
   * El golpe del martillo produce un ruido de banda ancha que ensucia el
   * espectro. Esperar a que ese transitorio pase mejora mucho la identificacion
   * de la nota, a cambio de retrasar la respuesta. 25 ms es el punto donde el
   * ruido ya cayo y la nota todavia no se ha apagado.
   */
  attackDelaySec: number;
  /**
   * Techo del umbral de ruido (RMS): el filtro nunca sera mas estricto que esto.
   *
   * Es un techo, no un valor fijo. El umbral de verdad se mide contra el ruido
   * de fondo real (ver `noiseMargin`) y solo se usa este cuando sale mayor,
   * de modo que el detector solo puede volverse mas sensible, nunca menos.
   *
   * Que fuera un valor fijo era el motivo por el que el microfono "no
   * escuchaba": 0,002 de RMS es mucho para un iPad a dos metros de un piano
   * acustico. Medido, por debajo de 0,0024 no se detectaba ni una nota, a
   * ninguna altura, y sin decir nada -- ni un fallo, ni un aviso, solo
   * silencio. Lo que recoge un microfono depende de la distancia, del aparato
   * y de la pieza; un numero fijo no puede valer para todos.
   */
  noiseFloorRms: number;
  /**
   * Cuanto tiene que destacar un fotograma sobre el ruido de fondo medido.
   *
   * El fondo se estima en marcha, asi que el umbral se ajusta solo: en una
   * habitacion callada baja hasta oir un piano tocado flojo, y en una ruidosa
   * sube para no perseguir el ruido. 4 son 12 dB, que es donde un ataque de
   * piano se separa del rumor de fondo sin pedir que se toque fuerte.
   */
  noiseMargin: number;
  /**
   * Suelo absoluto, por debajo del cual no se analiza pase lo que pase.
   *
   * Evita perseguir el ruido de cuantificacion cuando la entrada es silencio
   * digital de verdad, que es el unico caso en que el fondo medido tiende a
   * cero y el margen relativo dejaria de filtrar nada.
   *
   * 2e-5 esta justo por encima del ruido de cuantificacion de 16 bits (1,8e-5
   * de RMS) y muy por debajo de cualquier sala real, que anda entre 1e-4 y
   * 1e-3. Es decir: filtra el silencio de un fichero y no filtra nada de lo
   * que recoge un microfono.
   */
  noiseFloorAbsolute: number;
  onset: Partial<OnsetOptions>;
  extraction: Partial<ExtractionOptions>;
}

export const DEFAULT_DETECTOR_OPTIONS: DetectorOptions = {
  sampleRate: 44100,
  fftSize: 4096,
  bassDelaySec: 0.6,
  hopSize: 512,
  a4: 440,
  attackDelaySec: 0.16,
  noiseFloorRms: 0.002,
  noiseMargin: 4,
  noiseFloorAbsolute: 2e-5,
  onset: {},
  extraction: {},
};

/**
 * Detector por microfono.
 *
 * Uso: `process(bloque)` por cada bloque de audio que llega, y devuelve las
 * notas detectadas en ese bloque. Es sincrono y sin asignaciones en el camino
 * caliente, para poder vivir dentro de un AudioWorklet.
 */
/**
 * Fraccion del pico por debajo de la linea de preparacion a partir de la cual
 * se considera que la nota es grave y se pospone entera.
 */
const LOW_ENERGY_RATIO = 0.5;

/**
 * Con que rapidez sigue al ruido de fondo cuando el nivel BAJA.
 *
 * Deprisa, porque una bajada es informacion fiable: si el fotograma esta mas
 * flojo que el fondo que creiamos, el fondo era ese y no el otro.
 */
const FONDO_BAJADA = 0.3;

/**
 * Y cuando SUBE: muy despacio, que es lo que hace util la estimacion.
 *
 * Tocar sube el nivel medio, y si el fondo siguiera a las notas se perseguiria
 * a si mismo hasta dejar de oirlas. A 0,0005 por fotograma la constante de
 * tiempo es de unos veinte segundos: suficiente para adaptarse a otra sala o a
 * que arranque un ventilador, demasiado lento para que lo mueva un pasaje.
 */
const FONDO_SUBIDA = 0.0005;

export class MicrophoneNoteDetector {
  private readonly options: DetectorOptions;
  private readonly fft: FFT;
  private readonly window: Float64Array;
  /** Buffer circular con la ventana de analisis. */
  private readonly ring: Float64Array;
  private ringWrite = 0;
  private readonly frameBuffer: Float64Array;
  private readonly spectrum: Float64Array;
  private previousSpectrum: Float64Array;
  private readonly onsetDetector: StreamingOnsetDetector;
  /**
   * La altura se identifica sobre la CQT, no sobre esta FFT. La FFT corta
   * sigue decidiendo *cuando* suena una nota, que es lo que tiene que ser
   * rapido; la CQT decide *que* nota es, y para eso necesita una ventana larga
   * en el grave que esta FFT no le puede dar. Separar las dos preguntas es lo
   * que permite tener las dos cosas.
   */
  private readonly pitch: CqtPitchAnalyser;

  /** Muestras acumuladas desde el inicio; es el reloj del detector. */
  private samplesSeen = 0;
  private samplesSinceHop = 0;
  /**
   * Ruido de fondo estimado, en RMS. Arranca sin valor y lo toma del primer
   * fotograma: empezar en cero haria que el umbral tardase en subir y el
   * primer segundo de una sala ruidosa se llenase de notas inventadas.
   */
  private fondo: number | null = null;
  /** Ataques esperando a que pase el transitorio para analizarse. */
  private readonly pendingAttacks: Array<{
    atSample: number;
    timeSec: number;
    /** Energia por tecla justo antes de esta nota, para analizar el incremento. */
    before: Float64Array;
    /** Muestra en la que toca la segunda pasada, la del grave. */
    bassAtSample: number;
    /** Tecla mas grave ya resuelta en la primera pasada. */
    resolvedUpTo: number;
    /** Si la primera pasada ya se hizo. */
    firstDone: boolean;
    /** Resolver ya, porque llega otro ataque. */
    flush: boolean;
    /**
     * Cuantas muestras atras hay que mirar al resolver por vaciado.
     *
     * Al llegar un ataque nuevo, la ventana ya contiene su nota, asi que
     * analizar "ahora" mezclaria las dos: medido en un trino a 0,14 s por
     * nota, salia un racimo de cinco alturas donde habia una. Se analiza la
     * ventana que **termina justo antes** del ataque nuevo, que contiene la
     * nota anterior entera y nada de la siguiente.
     */
    flushDelay: number;
  }> = [];

  constructor(options: Partial<DetectorOptions> = {}) {
    this.options = { ...DEFAULT_DETECTOR_OPTIONS, ...options };
    this.fft = new FFT(this.options.fftSize);
    this.pitch = new CqtPitchAnalyser({
      sampleRate: this.options.sampleRate,
      a4: this.options.a4,
    });
    this.window = hannWindow(this.options.fftSize);
    this.ring = new Float64Array(this.options.fftSize);
    this.frameBuffer = new Float64Array(this.options.fftSize);
    const bins = (this.options.fftSize >> 1) + 1;
    this.spectrum = new Float64Array(bins);
    this.previousSpectrum = new Float64Array(bins);
    this.onsetDetector = new StreamingOnsetDetector(
      this.options.hopSize / this.options.sampleRate,
      {
        // La ventana de la mediana tiene que ser mas larga que la subida de un
        // ataque, y esa subida dura lo que dure la ventana de la FFT: con una
        // FFT de 8192 a 44,1 kHz son 186 ms, es decir 16 fotogramas de salto
        // 512. Con la semiventana fija en 6 que habia antes, la mediana subia
        // junto con el ataque y el pico no la superaba nunca: con fftSize 8192
        // el detector no encontraba **ningun** ataque, aunque con 4096
        // funcionara de milagro por un fotograma. Se deriva del tamaño de la
        // FFT para que el detector funcione a cualquier resolucion.
        medianHalfWindow: Math.max(6, Math.round((1.5 * this.options.fftSize) / this.options.hopSize)),
        ...this.options.onset,
      },
    );
  }

  /** Segundos transcurridos segun el reloj de muestras del detector. */
  get currentTimeSec(): number {
    return this.samplesSeen / this.options.sampleRate;
  }

  /**
   * Latencia intrinseca del detector, en milisegundos.
   *
   * Es el error con el que se **fecha** una nota: media ventana de analisis (el
   * centro de masa de la ventana de Hann) y el fotograma extra que cuesta
   * confirmar el maximo local del flujo.
   *
   * No incluye el retardo de identificacion, y es importante que no lo
   * incluya. Son dos cosas distintas: esto es cuanto se equivoca la marca de
   * tiempo, y aquello es cuanto tarda la app en enterarse. La marca de tiempo
   * ya se corrige al detectar el ataque, asi que sumarle ademas el retardo de
   * identificacion adelantaria todas las notas 160 ms.
   *
   * La calibracion mide la latencia total real del dispositivo, que incluye
   * ademas el buffer del sistema de audio; este valor sirve de punto de partida
   * y de comprobacion de cordura.
   */
  /**
   * Cuanto audio necesita para resolver esa nota, en segundos.
   *
   * La app lo usa para saber cuanto tiempo dar por sonando una nota oida: un
   * piano no manda "tecla suelta" como el MIDI, asi que hay que decidirlo por
   * tiempo, y la escala natural de esa decision es la del propio analisis.
   */
  windowSecFor(midi: number): number {
    return this.pitch.windowSecFor(midi);
  }

  get intrinsicLatencyMs(): number {
    const { fftSize, hopSize, sampleRate } = this.options;
    const halfWindow = fftSize / 2 / sampleRate;
    const confirmFrame = hopSize / sampleRate;
    return (halfWindow + confirmFrame) * 1000;
  }

  /**
   * Cuanto tarda la app en enterarse de una nota, en milisegundos.
   *
   * Distinto de `intrinsicLatencyMs`: la nota se fecha bien, pero se sabe cual
   * es un poco despues, porque identificar la altura exige haber oido una
   * fraccion del atomo de la CQT -- 98 ms para un Do5, 467 para un La2. Es el
   * precio de separar semitonos contiguos de verdad, y se paga en cuanto tarda
   * en encenderse la tecla en pantalla, no en la puntuacion.
   *
   * El grave llega mas tarde todavia, en la segunda pasada: `bassDelaySec`.
   */
  get identificationDelayMs(): number {
    return this.options.attackDelaySec * 1000;
  }

  /**
   * Procesa un bloque de audio.
   *
   * @param block muestras mono en [-1, 1].
   * @returns notas detectadas en este bloque.
   */
  process(block: Float32Array | Float64Array): PlayedNote[] {
    const detected: PlayedNote[] = [];
    const { fftSize, hopSize } = this.options;

    // La CQT necesita ver el audio aunque no haya ataque: cuando lo haya, ya
    // tendra la ventana llena y podra contestar en el acto.
    this.pitch.push(block);

    for (let i = 0; i < block.length; i++) {
      this.ring[this.ringWrite] = block[i]!;
      this.ringWrite = (this.ringWrite + 1) % fftSize;
      this.samplesSeen += 1;
      this.samplesSinceHop += 1;

      if (this.samplesSinceHop < hopSize) continue;
      this.samplesSinceHop = 0;

      this.analyzeFrame(detected);
    }

    return detected;
  }

  /** Un fotograma: flujo espectral, deteccion de ataque y, si toca, altura. */
  private analyzeFrame(out: PlayedNote[]): void {
    const { fftSize, sampleRate, noiseFloorRms, noiseMargin, noiseFloorAbsolute } =
      this.options;
    // Margen extra para que la instantanea no roce el ataque.
    const preRollSamples = Math.round(0.02 * sampleRate);

    // Desenrolla el buffer circular en orden cronologico y aplica la ventana.
    let sumSq = 0;
    for (let i = 0; i < fftSize; i++) {
      const sample = this.ring[(this.ringWrite + i) % fftSize]!;
      sumSq += sample * sample;
      this.frameBuffer[i] = sample * this.window[i]!;
    }
    const rms = Math.sqrt(sumSq / fftSize);

    // Se sigue al ruido de fondo con dos velocidades distintas: ver
    // FONDO_BAJADA y FONDO_SUBIDA. Se actualiza en todos los fotogramas, antes
    // de decidir nada, para que el umbral del fotograma actual ya cuente con el.
    this.fondo = this.fondo === null
      ? rms
      : this.fondo + (rms - this.fondo) * (rms < this.fondo ? FONDO_BAJADA : FONDO_SUBIDA);

    // El umbral: destacar sobre el fondo medido, con un suelo absoluto debajo
    // y el valor de siempre como techo. Acotarlo por arriba es lo que hace que
    // este cambio solo pueda anadir sensibilidad: donde antes se oia, se sigue
    // oyendo igual.
    //
    // Se usa en los TRES sitios que filtran por nivel, y eso importa: el
    // ataque, la primera pasada y la del grave. Arreglar solo el primero no
    // cambiaba nada medible -- los ataques pasaban y las notas se caian
    // calladas en la resolucion, que es justo el sintoma que se venia a
    // arreglar.
    const umbralDeRuido = Math.min(
      noiseFloorRms,
      Math.max(noiseFloorAbsolute, this.fondo * noiseMargin),
    );

    const mag = this.fft.magnitudeSpectrum(this.frameBuffer);
    this.spectrum.set(mag.subarray(0, this.spectrum.length));

    // El flujo se le pasa al detector de ataques **siempre**, tambien en
    // silencio. Antes solo se le pasaba por encima del umbral de ruido, y eso
    // tenia una consecuencia que costo ver: el umbral del detector es la
    // mediana movil del flujo reciente, asi que en silencio no acumulaba
    // historia ninguna y la primera nota de la sesion llegaba sin referencia
    // contra la que compararse. El unico flujo en su historia era el de la
    // propia nota subiendo, de modo que la mediana subia con ella y el pico no
    // despegaba del umbral hasta mucho despues: una nota pulsada en 0,30 s se
    // detectaba en 0,68. Alimentandolo en silencio la mediana vale lo que vale
    // el ruido de fondo, que es con lo que hay que comparar.
    const flux = spectralFlux(this.spectrum, this.previousSpectrum);
    const onset = this.onsetDetector.push(flux);
    // El umbral de ruido sigue decidiendo si el ataque se convierte en nota:
    // sirve para no perseguir ataques en el silencio, no para cegar la mediana.
    if (onset && rms >= umbralDeRuido) {
      // El instante del ataque se corrige al centro de la ventana que lo
      // contenia: la ventana de Hann centra su masa ahi, de modo que el evento
      // sonoro ocurrio aproximadamente medio ventana antes del final del
      // fotograma, no al final.
      const timeSec = Math.max(0, this.currentTimeSec - fftSize / 2 / sampleRate);
      // Un ataque nuevo cancela la segunda pasada del anterior: en un pasaje
      // rapido la nota siguiente ya esta en la ventana y analizar el grave de
      // la anterior solo mezclaria las dos. Un pasaje rapido no esta en el
      // grave profundo, asi que no se pierde nada que importe.
      // Un ataque nuevo obliga a resolver el anterior ahora mismo: a partir de
      // este instante la ventana contiene las dos notas y ya no se pueden
      // separar. La regla de preparacion protege el resultado -- solo se
      // eligen las teclas que ya tenian evidencia -- asi que una nota rapida
      // se identifica con lo que hubiera, no con lo que haya luego mezclado.
      for (const pendiente of this.pendingAttacks) {
        pendiente.bassAtSample = Number.MAX_SAFE_INTEGER;
        pendiente.flush = true;
        pendiente.flushDelay =
          Math.round((this.currentTimeSec - timeSec) * sampleRate) + preRollSamples;
      }

      this.pendingAttacks.push({
        bassAtSample: this.samplesSeen + Math.round(this.options.bassDelaySec * sampleRate),
        resolvedUpTo: 0,
        firstDone: false,
        flush: false,
        flushDelay: 0,
        atSample: this.samplesSeen + Math.round(this.options.attackDelaySec * sampleRate),
        timeSec,
        // La instantanea tiene que mirar a **antes** de la nota. El ataque se
        // confirma medio fotograma despues de ocurrir, asi que para entonces
        // el anillo ya contiene su principio; si se tomara aqui mismo, el
        // incremento cancelaria parte de la propia nota que se quiere oir.
        before: this.pitch.snapshot(Math.round((this.currentTimeSec - timeSec) * sampleRate) + preRollSamples),
      });
    }

    // Dos pasadas por ataque.
    //
    // La primera, al poco del golpe, resuelve todo lo que ya tiene evidencia,
    // que en la practica es de la mitad del teclado para arriba: el atomo de
    // un Do5 dura 98 ms y el de un La2, 467. La segunda, mas tarde, recoge el
    // grave, y solo el grave, para no repetir lo ya dicho.
    //
    // Hacerlo en una sola pasada obliga a elegir entre responder tarde a todo
    // o responder mal al grave. Asi el agudo responde en cuanto puede y el
    // grave cuando fisicamente se puede, que es lo mejor que hay.
    for (let i = 0; i < this.pendingAttacks.length; ) {
      const attack = this.pendingAttacks[i]!;
      let done = false;

      if (!attack.firstDone && (attack.atSample <= this.samplesSeen || attack.flush)) {
        attack.firstDone = true;
        const delaySamples = attack.flush ? attack.flushDelay : 0;
        const visto = this.currentTimeSec - attack.timeSec - delaySamples / sampleRate;
        const ready = this.pitch.readyKey(visto);
        attack.resolvedUpTo = ready;
        // Si el grueso de la energia esta por debajo de lo que ya se puede
        // elegir, la nota es grave: se deja entera para la segunda pasada.
        const esGrave =
          !attack.flush &&
          ready > 0 &&
          this.pitch.lowEnergyRatio(ready, attack.before) >= LOW_ENERGY_RATIO;
        if (rms >= umbralDeRuido && !esGrave) {
          out.push(
            ...this.identify(attack.timeSec, rms, attack.before, { min: ready, delaySamples }),
          );
        } else if (esGrave) {
          // Nada resuelto aun: la segunda pasada mirara el teclado entero.
          attack.resolvedUpTo = Number.POSITIVE_INFINITY;
        }
        if (ready === 0) done = true;
      }

      if (!done && attack.firstDone && attack.bassAtSample <= this.samplesSeen) {
        const ready = this.pitch.readyKey(this.currentTimeSec - attack.timeSec);
        if (rms >= umbralDeRuido && ready < attack.resolvedUpTo) {
          const max = Number.isFinite(attack.resolvedUpTo)
            ? attack.resolvedUpTo - 1
            : Number.POSITIVE_INFINITY;
          out.push(...this.identify(attack.timeSec, rms, attack.before, { min: ready, max }));
        }
        done = true;
      }

      // Un ataque cuya segunda pasada se cancelo se descarta sin mas.
      if (!done && attack.firstDone && attack.bassAtSample === Number.MAX_SAFE_INTEGER) done = true;

      if (done) this.pendingAttacks.splice(i, 1);
      else i += 1;
    }

    const tmp = this.previousSpectrum;
    this.previousSpectrum = Float64Array.from(this.spectrum);
    void tmp;
  }

  /** Identifica las alturas presentes en el fotograma actual. */
  private identify(
    timeSec: number,
    rms: number,
    before: Float64Array,
    range?: { min?: number; max?: number; delaySamples?: number },
  ): PlayedNote[] {
    const { hits, cents } = this.pitch.analyse(timeSec, before, range);
    const threshold = this.options.extraction?.relativeThreshold ?? 0.12;

    return hits.map((h, i) => ({
      midi: this.pitch.keyToMidi(h.key),
      timeSec,
      // La velocity se estima de la energia del fotograma. No es la fuerza real
      // del martillo: el microfono no distingue "fuerte y lejos" de "flojo y
      // cerca". Sirve para el feedback dinamico, no para evaluar.
      velocity: rmsToVelocity(rms),
      centsOffset: cents[i] ?? 0,
      confidence: salienceToConfidence(h.relative, threshold),
      source: InputSource.Microphone,
    }));
  }

  reset(): void {
    this.ring.fill(0);
    this.previousSpectrum.fill(0);
    this.ringWrite = 0;
    this.samplesSeen = 0;
    this.samplesSinceHop = 0;
    this.pendingAttacks.length = 0;
    this.onsetDetector.reset();
    this.pitch.reset();
  }
}

/**
 * Convierte energia RMS a velocity MIDI.
 *
 * La percepcion de intensidad es logaritmica, asi que se mapea en decibelios.
 * El rango util va de -60 dBFS (pianissimo audible) a -6 dBFS (fortissimo sin
 * saturar), repartido sobre 1..127.
 */
export function rmsToVelocity(rms: number): number {
  if (rms <= 0) return 1;
  const db = 20 * Math.log10(rms);
  const normalized = (db + 60) / 54;
  return Math.max(1, Math.min(127, Math.round(1 + normalized * 126)));
}
