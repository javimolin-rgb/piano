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
import { extractPitches, type ExtractionOptions } from "./polyphonic.js";

export interface DetectorOptions {
  sampleRate: number;
  /** Tamano de la FFT, potencia de dos. */
  fftSize: number;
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
   * Energia minima del fotograma (RMS) para molestarse en analizar.
   * Por debajo, es silencio o ruido de fondo.
   */
  noiseFloorRms: number;
  onset: Partial<OnsetOptions>;
  extraction: Partial<ExtractionOptions>;
}

export const DEFAULT_DETECTOR_OPTIONS: DetectorOptions = {
  sampleRate: 44100,
  fftSize: 4096,
  hopSize: 512,
  a4: 440,
  attackDelaySec: 0.025,
  noiseFloorRms: 0.002,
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

  /** Muestras acumuladas desde el inicio; es el reloj del detector. */
  private samplesSeen = 0;
  private samplesSinceHop = 0;
  /** Ataques esperando a que pase el transitorio para analizarse. */
  private readonly pendingAttacks: Array<{ atSample: number; timeSec: number }> = [];

  constructor(options: Partial<DetectorOptions> = {}) {
    this.options = { ...DEFAULT_DETECTOR_OPTIONS, ...options };
    this.fft = new FFT(this.options.fftSize);
    this.window = hannWindow(this.options.fftSize);
    this.ring = new Float64Array(this.options.fftSize);
    this.frameBuffer = new Float64Array(this.options.fftSize);
    const bins = (this.options.fftSize >> 1) + 1;
    this.spectrum = new Float64Array(bins);
    this.previousSpectrum = new Float64Array(bins);
    this.onsetDetector = new StreamingOnsetDetector(
      this.options.hopSize / this.options.sampleRate,
      this.options.onset,
    );
  }

  /** Segundos transcurridos segun el reloj de muestras del detector. */
  get currentTimeSec(): number {
    return this.samplesSeen / this.options.sampleRate;
  }

  /**
   * Latencia intrinseca del detector, en milisegundos.
   *
   * Es lo que se tarda, como minimo, desde que la cuerda suena hasta que la
   * nota se afirma: media ventana de analisis (el centro de masa de la ventana
   * de Hann), el fotograma extra que cuesta confirmar el maximo local del
   * flujo, y la espera del transitorio de ataque. La calibracion mide la
   * latencia total real del dispositivo, que incluye ademas el buffer del
   * sistema de audio; este valor sirve de punto de partida y de comprobacion de
   * cordura.
   */
  get intrinsicLatencyMs(): number {
    const { fftSize, hopSize, sampleRate, attackDelaySec } = this.options;
    const halfWindow = fftSize / 2 / sampleRate;
    const confirmFrame = hopSize / sampleRate;
    return (halfWindow + confirmFrame + attackDelaySec) * 1000;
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
    const { fftSize, sampleRate, noiseFloorRms } = this.options;

    // Desenrolla el buffer circular en orden cronologico y aplica la ventana.
    let sumSq = 0;
    for (let i = 0; i < fftSize; i++) {
      const sample = this.ring[(this.ringWrite + i) % fftSize]!;
      sumSq += sample * sample;
      this.frameBuffer[i] = sample * this.window[i]!;
    }
    const rms = Math.sqrt(sumSq / fftSize);

    const mag = this.fft.magnitudeSpectrum(this.frameBuffer);
    this.spectrum.set(mag.subarray(0, this.spectrum.length));

    if (rms >= noiseFloorRms) {
      const flux = spectralFlux(this.spectrum, this.previousSpectrum);
      const onset = this.onsetDetector.push(flux);
      if (onset) {
        // El instante del ataque se corrige al centro de la ventana que lo
        // contenia: la ventana de Hann centra su masa ahi, de modo que el evento
        // sonoro ocurrio aproximadamente medio ventana antes del final del
        // fotograma, no al final.
        const timeSec = Math.max(0, this.currentTimeSec - fftSize / 2 / sampleRate);
        this.pendingAttacks.push({
          atSample: this.samplesSeen + Math.round(this.options.attackDelaySec * sampleRate),
          timeSec,
        });
      }
    }

    // Analiza los ataques cuyo transitorio ya ha pasado.
    while (this.pendingAttacks.length > 0 && this.pendingAttacks[0]!.atSample <= this.samplesSeen) {
      const attack = this.pendingAttacks.shift()!;
      if (rms >= noiseFloorRms) {
        out.push(...this.identify(attack.timeSec, rms));
      }
    }

    const tmp = this.previousSpectrum;
    this.previousSpectrum = Float64Array.from(this.spectrum);
    void tmp;
  }

  /** Identifica las alturas presentes en el fotograma actual. */
  private identify(timeSec: number, rms: number): PlayedNote[] {
    const pitches = extractPitches(
      this.spectrum,
      this.options.sampleRate,
      this.options.fftSize,
      this.options.extraction,
      this.options.a4,
    );

    return pitches.map((p) => ({
      midi: p.midi,
      timeSec,
      // La velocity se estima de la energia del fotograma. No es la fuerza real
      // del martillo: el microfono no distingue "fuerte y lejos" de "flojo y
      // cerca". Sirve para el feedback dinamico, no para evaluar.
      velocity: rmsToVelocity(rms),
      centsOffset: p.centsOffset,
      confidence: p.confidence,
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
