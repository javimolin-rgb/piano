/**
 * Transcripcion de audio a notas, dentro del navegador.
 *
 * Por que existe, habiendo un servicio
 * ------------------------------------
 * `services/transcription` hace esto mejor: es Python, puede cargar un modelo
 * entrenado y no tiene prisa. Pero vive en `127.0.0.1`, y en un iPad no hay
 * ningun 127.0.0.1 que valga: la app instalada en la pantalla de inicio no
 * tiene detras ningun servidor. Sin esto, importar una cancion -- que es la
 * primera cosa que hace quien abre la app -- no funcionaria en el unico
 * dispositivo en el que se va a usar.
 *
 * Es el **mismo algoritmo**, portado: la misma CQT, la misma saliencia
 * explicada con sus cuatro criterios, la misma regla de decodificacion de
 * Onsets & Frames. No es una version descafeinada ni un camino alternativo que
 * haya que mantener aparte; es el modelo espectral del servicio compilado a
 * otra maquina. Cuando el servicio esta disponible se prefiere, porque ademas
 * puede usar el modelo entrenado; cuando no lo esta, esto da un resultado del
 * mismo orden.
 *
 * Lo unico que cambia es el presupuesto. En una tableta hay que resolver una
 * cancion de tres minutos sin bloquear la interfaz, asi que el trabajo se
 * trocea y se cede el control entre trozos.
 */

import { estimateKey, estimateTempo } from "@anything-piano/core";

import { ConstantQTransform, DEFAULT_CQT_OPTIONS } from "./cqt.js";
import {
  DEFAULT_KEY_SALIENCE_OPTIONS,
  extractKeys,
  isTonal,
  type KeySalienceOptions,
} from "./key-salience.js";

/** Tecla mas grave de un piano de 88 teclas. */
const LOWEST_MIDI = 21;
const N_KEYS = 88;

/** Frecuencia de muestreo a la que trabaja el analisis. */
export const ANALYSIS_SAMPLE_RATE = DEFAULT_CQT_OPTIONS.sampleRate;

export interface TranscribedNote {
  midi: number;
  onsetSec: number;
  offsetSec: number;
  velocity: number;
  confidence: number;
}

export interface BrowserTranscription {
  notes: TranscribedNote[];
  tempoBpm: number;
  timeSignature: [number, number];
  downbeatOffsetSec: number;
  keyRoot: number;
  keyIsMinor: boolean;
  durationSec: number;
}

export interface TranscribeOptions {
  /** Salto entre fotogramas, en muestras a `ANALYSIS_SAMPLE_RATE`. */
  hopSize: number;
  /** Umbral de la rama de ataques. */
  onsetThreshold: number;
  /** Umbral de la rama de permanencia. */
  frameThreshold: number;
  /** Percentil de la saliencia activa en que se centra la rama de permanencia. */
  framePercentile: number;
  /** Anchura de esa sigmoide, en decibelios. */
  frameWidthDb: number;
  /** Percentil que sirve de suelo a la subida relativa de la rama de ataques. */
  riseFloorPercentile: number;
  /** Duracion minima de una nota: por debajo es un artefacto. */
  minDurationSec: number;
  /**
   * Margen tras el ataque para que la permanencia confirme la nota.
   *
   * Hace falta porque el ataque se detecta como derivada y la derivada es
   * maxima a mitad de la subida, cuando el nivel todavia no ha llegado. Sin
   * este margen, la primera nota de una frase -- la unica que no tiene otra
   * sonando que le levante el nivel de partida -- nacia y moria en el mismo
   * fotograma, y en una escala se detectaban las ocho menos la primera.
   */
  onsetGraceSec: number;
  /** Duracion maxima. Protege del pedal pisado, que si no alarga sin fin. */
  maxDurationSec: number;
  /** Separacion minima entre dos ataques de la misma tecla. */
  minRepeatSec: number;
  /** Confianza minima para conservar una nota. */
  minConfidence: number;
  /** Maximo de notas simultaneas. Diez dedos, mas margen para el pedal. */
  maxPolyphony: number;
  /** Referencia de afinacion. */
  a4: number;
  /**
   * Fotogramas no tonales que se puentean si estan rodeados de musica.
   *
   * El criterio de tonalidad descarta un fotograma cuya energia esta repartida
   * en vez de concentrada en unas pocas teclas, que es como se distingue el
   * ruido de la musica. Pero el **ataque de un martillo es ruido**: durante
   * unos 20 ms la cuerda aun no vibra limpia y el espectro es de banda ancha.
   * Medido en un acorde, la concentracion cae a 14 justo en el ataque, por
   * debajo del umbral de 20, y el fotograma entero se descartaba.
   *
   * El efecto era que la saliencia caia a cero en mitad de la subida y la curva
   * de ataque salia partida en dos jorobas, asi que cada acorde se detectaba
   * **dos veces**, 140 ms aparte. Justo el momento mas informativo de la nota
   * era el que se tiraba.
   *
   * Un fotograma rodeado de fotogramas tonales no es ruido, sea cual sea su
   * concentracion: es el ataque o un golpe de pedal. Asi que se analiza
   * igualmente. Lo que el criterio sigue filtrando es lo que debe filtrar:
   * ruido **sostenido** -- la sala vacia, un aplauso, la aguja del disco --
   * que dura mucho mas que estos pocos fotogramas.
   */
  transientBridgeFrames: number;
  /**
   * Subida minima de energia cruda en el ataque, como fraccion del nivel de
   * esa tecla. Por debajo, lo que hay en esa tecla no lo ha puesto un martillo.
   */
  rawRiseRatio: number;
  /** Parametros de la extraccion de teclas. */
  salience: Partial<KeySalienceOptions>;
  /** Se llama con el avance, 0..1. Devolver una promesa cede el control. */
  onProgress?: (fraction: number) => void | Promise<void>;
}

export const DEFAULT_TRANSCRIBE_OPTIONS: Omit<TranscribeOptions, "onProgress"> = {
  hopSize: 256,
  onsetThreshold: 0.5,
  frameThreshold: 0.4,
  framePercentile: 55,
  // Barrido sobre 11 casos (74 notas): con 8 dB se pierden 7 notas, todas las
  // mas flojas de la toma; con 20, cinco, y ninguna de mas. Mas arriba de 24
  // empiezan a colarse fantasmas. 20 dB es ademas lo que separa un mezzoforte
  // de un pianissimo, asi que la sigmoide cubre la dinamica de la pieza.
  frameWidthDb: 20,
  // Con el suelo en el percentil 25 se perdian 4 notas mas: en una grabacion
  // con mucho silencio, el percentil bajo cae entre los residuos y deja que
  // cualquier tecla casi muda produzca subidas relativas enormes.
  riseFloorPercentile: 50,
  minDurationSec: 0.045,
  onsetGraceSec: 0.06,
  maxDurationSec: 8.0,
  minRepeatSec: 0.06,
  minConfidence: 0.25,
  maxPolyphony: 12,
  a4: 440,
  // 3 fotogramas son 35 ms a 86 fps: mas que cualquier transitorio de martillo
  // y mucho menos que el hueco mas corto entre dos notas.
  transientBridgeFrames: 3,
  // Barrido sobre 15 casos (88 notas): a 0,02 quedan 3 notas fantasma; a 0,05,
  // una sola, sin perder ninguna mas; de 0,08 en adelante empiezan a caer
  // notas reales, y a 0,25 se cae la mitad de la pieza.
  rawRiseRatio: 0.05,
  salience: {},
};

/**
 * Remuestrea a `ANALYSIS_SAMPLE_RATE` con interpolacion lineal.
 *
 * La interpolacion lineal es un filtro paso bajo pobre y al bajar de frecuencia
 * deja algo de solapamiento. Aqui no importa: la CQT solo mira hasta 4.186 Hz
 * (el Do8, la tecla mas aguda), muy por debajo de la mitad de 22.050, asi que
 * lo que se solapa cae fuera de los bins que se usan.
 */
export function resample(input: Float32Array | Float64Array, fromRate: number): Float64Array {
  if (fromRate === ANALYSIS_SAMPLE_RATE) return Float64Array.from(input);
  const ratio = ANALYSIS_SAMPLE_RATE / fromRate;
  const out = new Float64Array(Math.max(0, Math.floor(input.length * ratio)));
  for (let i = 0; i < out.length; i++) {
    const src = i / ratio;
    const i0 = Math.floor(src);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = src - i0;
    out[i] = (input[i0] ?? 0) * (1 - frac) + (input[i1] ?? 0) * frac;
  }
  return out;
}

/** Muestra en `index`, reflejando en los extremos como hace `np.pad`. */
function sampleReflected(samples: Float64Array, index: number): number {
  const n = samples.length;
  if (n === 0) return 0;
  if (n === 1) return samples[0]!;
  let i = index;
  // Reflexion sin repetir el borde: ...2 1 0 1 2... igual que mode="reflect".
  const period = 2 * (n - 1);
  i = ((i % period) + period) % period;
  if (i >= n) i = period - i;
  return samples[i]!;
}

/** Percentil sobre todos los valores de una matriz de fotogramas. */
function percentileOfMatrix(frames: readonly Float64Array[], p: number): number {
  let count = 0;
  for (const frame of frames) count += frame.length;
  const flat = new Float64Array(count);
  let at = 0;
  for (const frame of frames) {
    flat.set(frame, at);
    at += frame.length;
  }
  return percentile(flat, p);
}

/** Percentil de un array, con interpolacion lineal entre vecinos. */
function percentile(values: Float64Array, p: number): number {
  if (values.length === 0) return 0;
  const sorted = Float64Array.from(values).sort();
  const pos = ((sorted.length - 1) * p) / 100;
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/**
 * Matriz tiempo-altura de saliencia: lo que el modelo cree que suena.
 *
 * Es el equivalente del `predict` del servicio. Se devuelve aparte de la
 * decodificacion porque es la parte cara, y asi se puede medir y probar sola.
 */
export async function analyseSalience(
  audio: Float32Array | Float64Array,
  sampleRate: number,
  options: Partial<TranscribeOptions> = {},
): Promise<{
  salience: Float64Array[];
  /** Energia por tecla antes de cancelar nada: la que mide si algo *subio*. */
  raw: Float64Array[];
  frameRate: number;
  durationSec: number;
}> {
  const o = { ...DEFAULT_TRANSCRIBE_OPTIONS, ...options };
  const samples = resample(audio, sampleRate);
  const durationSec = samples.length / ANALYSIS_SAMPLE_RATE;

  const cqt = new ConstantQTransform({ a4: o.a4 });
  const salienceOptions: KeySalienceOptions = {
    ...DEFAULT_KEY_SALIENCE_OPTIONS,
    floorKey: cqt.floorKey,
    /**
     * Umbral de faldon espectral, **distinto** del que usa el detector en
     * vivo, y a proposito.
     *
     * Una linea espectral no cae a plomo fuera de su bin. Mientras la nota
     * suena quieta el faldon es despreciable -- medido, el 1,4 % de la nota --
     * pero al soltar la tecla la nota cambia de amplitud dentro de la ventana
     * de analisis, y modular una sinusoide es ensancharla: en el apagado los
     * dos semitonos vecinos llegan al 60 % del pico durante unos 100 ms.
     *
     * El detector en vivo no ve eso nunca, porque solo analiza la ventana del
     * ataque, y por eso alli el umbral es 0,12. Aqui se analiza la grabacion
     * entera, apagados incluidos. Con 0,12, un Do4 fuerte producia un Si3 y un
     * Do#4 fantasma en su propio apagado, que es exactamente el error que se
     * supone que esto no comete.
     *
     * 0,9 es el valor que el servicio de Python tiene medido para este mismo
     * trabajo: en un barrido sobre pares de semitonos contiguos da 6 fallos de
     * 21, frente a 7 u 8 con cualquier valor por debajo.
     */
    neighbourRatio: 0.9,
    ...o.salience,
  };

  const frame = new Float64Array(cqt.fftSize);
  const bins = new Float64Array(cqt.binCount);
  const perKey = new Float64Array(N_KEYS);

  const frames: Float64Array[] = [];
  const total = Math.max(1, Math.ceil(samples.length / o.hopSize));

  const raw: Float64Array[] = [];
  for (let f = 0; f < total; f++) {
    // El fotograma f se centra en la muestra f*hop, con la senal reflejada en
    // los extremos, igual que el servicio. La reflexion, y no el relleno con
    // ceros, es lo que hace que la primera nota se analice entera en vez de
    // contra medio silencio: con ceros, su ataque sale rebajado y la nota puede
    // no cruzar el umbral hasta un par de fotogramas despues.
    const start = f * o.hopSize - (cqt.fftSize >> 1);
    for (let i = 0; i < cqt.fftSize; i++) {
      frame[i] = sampleReflected(samples, start + i);
    }
    cqt.transformFrame(frame, bins);
    cqt.collapseToKeys(bins, perKey);
    raw.push(Float64Array.from(perKey));

    if (o.onProgress && (f & 31) === 0) await o.onProgress((0.75 * f) / total);
  }

  // Nivel de referencia de toda la toma.
  //
  // Es el percentil 99,9 de la energia por tecla de la grabacion entera, no el
  // pico: con el pico, un solo golpe fuerte subiria el suelo de audibilidad de
  // toda la pieza y haria desaparecer los pasajes suaves. Y tampoco el pico de
  // cada fotograma, porque en uno practicamente mudo -- el silencio inicial, el
  // hueco entre dos frases -- el "pico" es ruido de fondo, y medido contra si
  // mismo el ruido sale sobresaliente.
  //
  // Medido: usando el pico en vez del percentil, el suelo sube lo justo para
  // que los fotogramas de media subida del ataque no lo crucen, y la curva de
  // ataque de un acorde sale partida en dos jorobas; cada acorde se detectaba
  // dos veces, 140 ms aparte.
  const reference = percentileOfMatrix(raw, 99.9);

  // Que fotogramas pasan el criterio de tonalidad por si mismos.
  const tonal = raw.map((frame) => isTonal(frame, salienceOptions.tonalityRatio));

  // Y cuales se puentean: no son tonales, pero tienen musica a los dos lados a
  // menos de `transientBridgeFrames`. Son los transitorios de ataque.
  const bridged = new Uint8Array(raw.length);
  for (let f = 0; f < raw.length; f++) {
    if (tonal[f]) continue;
    let before = false;
    let after = false;
    for (let d = 1; d <= o.transientBridgeFrames; d++) {
      if (f - d >= 0 && tonal[f - d]) before = true;
      if (f + d < raw.length && tonal[f + d]) after = true;
    }
    if (before && after) bridged[f] = 1;
  }

  // Al puentear se desactiva el criterio de tonalidad para ese fotograma (y
  // solo para ese): los otros tres criterios -- suelo de audibilidad, faldon
  // espectral y evidencia independiente -- siguen aplicandose enteros, asi que
  // un fotograma puenteado no puede inventar notas que los demas no admitirian.
  const bridgeOptions: KeySalienceOptions = { ...salienceOptions, tonalityRatio: 0 };

  for (let f = 0; f < raw.length; f++) {
    const out = new Float64Array(N_KEYS);
    if (tonal[f] || bridged[f] === 1) {
      const used = tonal[f] ? salienceOptions : bridgeOptions;
      for (const hit of extractKeys(raw[f]!, reference, used)) {
        out[hit.key] = hit.salience;
      }
    }
    frames.push(out);
    if (o.onProgress && (f & 31) === 0) {
      await o.onProgress(0.75 + (0.2 * f) / raw.length);
    }
  }

  return { salience: frames, raw, frameRate: ANALYSIS_SAMPLE_RATE / o.hopSize, durationSec };
}

/**
 * Comprime la saliencia a [0,1] con un umbral adaptativo.
 *
 * El umbral se fija en un percentil de los valores no nulos: tras la
 * cancelacion la matriz es muy dispersa -- en cada instante suenan unas pocas
 * de 88 teclas -- asi que un percentil sobre toda la matriz estimaria el nivel
 * del silencio. La sigmoide se escala con el propio umbral para que la
 * pendiente sea proporcional al nivel de la grabacion y no haya que ajustar
 * nada segun lo fuerte que se haya grabado.
 */
function toProbability(frames: readonly Float64Array[], p: number, slope: number): Float64Array[] {
  const active: number[] = [];
  for (const frame of frames) for (const v of frame) if (v > 0) active.push(v);
  if (active.length === 0) return frames.map(() => new Float64Array(N_KEYS));

  const threshold = percentile(Float64Array.from(active), p);
  if (threshold <= 0) return frames.map(() => new Float64Array(N_KEYS));

  return frames.map((frame) => {
    const out = new Float64Array(N_KEYS);
    for (let k = 0; k < N_KEYS; k++) {
      out[k] = 1 / (1 + Math.exp(-(frame[k]! - threshold) / (threshold * slope)));
    }
    return out;
  });
}

/**
 * Lo mismo, pero en decibelios: la version para la rama de permanencia.
 *
 * La dinamica de un piano es multiplicativa, no aditiva. Entre un pianissimo y
 * un fortissimo hay unos 48 dB, es decir un factor de 250, y una sigmoide
 * lineal centrada en un percentil no puede cubrir eso: cualquier nota 15 dB por
 * debajo del centro cae a una probabilidad de 0,09, muy por debajo del umbral,
 * por mucho que se baje el percentil.
 *
 * El efecto era el peor posible para una app de estudio: con melodia fuerte y
 * acompanamiento suave -- la textura mas corriente que hay -- **desaparecia el
 * acompanamiento entero**, es decir la mano izquierda. Medido, se perdian las
 * tres notas de bajo de cinco, y en un diminuendo las dos ultimas notas.
 *
 * En decibelios la misma sigmoide cubre el rango de un piano con una anchura
 * razonable, y el umbral pasa a significar lo que debe: "cuantos decibelios por
 * debajo del nivel tipico hay que estar para no contar como nota".
 */
function toProbabilityDb(
  frames: readonly Float64Array[],
  p: number,
  widthDb: number,
): Float64Array[] {
  const active: number[] = [];
  for (const frame of frames) for (const v of frame) if (v > 0) active.push(v);
  if (active.length === 0) return frames.map(() => new Float64Array(N_KEYS));

  const threshold = percentile(Float64Array.from(active), p);
  if (threshold <= 0) return frames.map(() => new Float64Array(N_KEYS));

  return frames.map((frame) => {
    const out = new Float64Array(N_KEYS);
    for (let k = 0; k < N_KEYS; k++) {
      const v = frame[k]!;
      if (v <= 0) continue;
      const db = 20 * Math.log10(v / threshold);
      out[k] = 1 / (1 + Math.exp(-db / widthDb));
    }
    return out;
  });
}

/**
 * Derivada temporal positiva de la saliencia, suavizada.
 *
 * El suavizado previo quita el temblor fotograma a fotograma que produciria
 * ataques duplicados; tres fotogramas son mas cortos que el ataque de un
 * martillo, asi que no borra ataques legitimos.
 */
function risingEdge(frames: readonly Float64Array[]): Float64Array[] {
  const smoothed = frames.map((_, f) => {
    const out = new Float64Array(N_KEYS);
    const a = frames[Math.max(0, f - 1)]!;
    const b = frames[f]!;
    const c = frames[Math.min(frames.length - 1, f + 1)]!;
    for (let k = 0; k < N_KEYS; k++) out[k] = (a[k]! + b[k]! + c[k]!) / 3;
    return out;
  });

  return smoothed.map((frame, f) => {
    const out = new Float64Array(N_KEYS);
    const prev = smoothed[Math.max(0, f - 1)]!;
    for (let k = 0; k < N_KEYS; k++) out[k] = Math.max(0, frame[k]! - prev[k]!);
    return out;
  });
}

/** Mediana movil de tres fotogramas, tecla a tecla. */
function medianFilter3(frames: readonly Float64Array[]): Float64Array[] {
  if (frames.length < 3) return frames.map((f) => Float64Array.from(f));
  return frames.map((frame, f) => {
    const out = new Float64Array(N_KEYS);
    const a = frames[Math.max(0, f - 1)]!;
    const c = frames[Math.min(frames.length - 1, f + 1)]!;
    for (let k = 0; k < N_KEYS; k++) {
      const x = a[k]!;
      const y = frame[k]!;
      const z = c[k]!;
      out[k] = Math.max(Math.min(x, y), Math.min(Math.max(x, y), z));
    }
    return out;
  });
}

/**
 * Subida **relativa** al nivel de la propia tecla.
 *
 * La rama de ataques mide cuanto crece la saliencia de una tecla. Medida en
 * absoluto, el ataque de una nota fuerte vale cien veces mas que el de una
 * suave, y como el umbral se fija en un percentil comun a toda la matriz, el
 * repique de un bajo flojo mientras suena una melodia fuerte no lo alcanza
 * nunca. Medido en una textura de melodia forte y acompanamiento piano -- la
 * mas corriente que hay -- se perdian los repiques del bajo.
 *
 * Dividiendo por el nivel que ya tenia esa tecla, la magnitud pasa a ser "en
 * que proporcion ha crecido", que es la misma para un golpe fuerte y uno flojo
 * porque volver a pulsar una tecla multiplica su energia, no le suma una
 * cantidad fija. El sumando del denominador es un nivel de referencia bajo de
 * la propia grabacion: evita que una tecla practicamente muda, donde cualquier
 * residuo cambia de valor por un factor enorme, produzca subidas relativas
 * gigantes de la nada.
 */
function relativeRise(frames: readonly Float64Array[], floorPercentile: number): Float64Array[] {
  const active: number[] = [];
  for (const frame of frames) for (const v of frame) if (v > 0) active.push(v);
  const floor = active.length > 0 ? percentile(Float64Array.from(active), floorPercentile) : 1;

  const rise = risingEdge(frames);
  return rise.map((frame, f) => {
    const previous = frames[Math.max(0, f - 1)]!;
    const out = new Float64Array(N_KEYS);
    for (let k = 0; k < N_KEYS; k++) out[k] = frame[k]! / (previous[k]! + floor);
    return out;
  });
}

/** Fotogramas donde nace una nota: maximos locales por encima del umbral. */
function onsetFrames(
  curve: readonly number[],
  threshold: number,
  minRepeatSec: number,
  frameRate: number,
): number[] {
  const peaks: number[] = [];
  let i = 0;
  while (i < curve.length) {
    if (curve[i]! < threshold) {
      i += 1;
      continue;
    }
    // Un ataque ocupa varios fotogramas seguidos por encima del umbral; se toma
    // el maximo del tramo como su instante.
    let best = i;
    let j = i;
    while (j < curve.length && curve[j]! >= threshold) {
      if (curve[j]! > curve[best]!) best = j;
      j += 1;
    }
    peaks.push(best);
    i = j;
  }

  const minGap = Math.max(1, Math.round(minRepeatSec * frameRate));
  const kept: number[] = [];
  for (const peak of peaks) {
    const last = kept[kept.length - 1];
    if (last !== undefined && peak - last < minGap) {
      if (curve[peak]! > curve[last]!) kept[kept.length - 1] = peak;
      continue;
    }
    kept.push(peak);
  }
  return kept;
}

/** Convierte las matrices en notas, con la regla de Onsets & Frames. */
export function decodeNotes(
  salience: readonly Float64Array[],
  frameRate: number,
  options: Partial<TranscribeOptions> = {},
  raw?: readonly Float64Array[],
): TranscribedNote[] {
  const o = { ...DEFAULT_TRANSCRIBE_OPTIONS, ...options };
  if (salience.length === 0) return [];

  /**
   * Energia cruda que ha **aparecido** en cada tecla, fotograma a fotograma.
   *
   * Es la prueba de que una tecla se ha pulsado de verdad. Una nota fantasma
   * nacida de la aritmetica de la cancelacion -- tipicamente una octava, cuyo
   * fundamental cae justo donde esta el segundo parcial de la nota de abajo --
   * no trae energia nueva consigo: la que tiene ya estaba ahi, puesta por el
   * parcial de otra nota que sono antes. Medido en Do4 + Do5 simultaneos,
   * aparecia un Do6 a los 0,43 y 0,52 s, bastante despues del unico ataque
   * real, y un Do5 que renacia a los 0,60.
   *
   * Offline se puede exigir esto; en vivo no, porque exige la linea de tiempo
   * entera. Es la unica parte en la que este camino sabe algo que el detector
   * en vivo no puede saber.
   */
  const rawRise = raw ? risingEdge(medianFilter3(raw)) : null;

  // La rama de permanencia se calcula sobre la saliencia pasada por una mediana
  // de tres fotogramas. Es para tapar agujeros de **un** fotograma, que los
  // hay: la cancelacion iterativa resuelve cada fotograma por su cuenta, y en
  // uno suelto puede aceptar una octava inferior fantasma que explica la nota
  // real como segundo parcial suyo y la cancela. Medido en un acorde
  // sostenido, el Do4 desaparecia a los 0,383 s y volvia a los 0,395: la nota
  // moria ahi y renacia, y el acorde salia por duplicado 100 ms despues.
  //
  // Una nota no deja de sonar durante 11 ms para volver. La mediana lo afirma
  // sin tocar los bordes de verdad: tres fotogramas no alargan un final real
  // mas que uno, y la rama de ataques se calcula aparte, asi que esto no
  // redondea ningun ataque.
  const frameProb = toProbabilityDb(medianFilter3(salience), o.framePercentile, o.frameWidthDb);
  // Dos medidas de la subida, y vale cualquiera de las dos. La absoluta
  // reconoce la primera nota de una frase, que nace del silencio y no tiene
  // proporcion que medir; la relativa reconoce el repique de un bajo flojo
  // bajo una melodia fuerte, que en absoluto no alcanza el umbral nunca.
  // Quedarse solo con la relativa costaba la primera nota de un pasaje
  // rapido: las demas, repicando sobre cuerdas que aun sonaban, subian el
  // percentil por encima de ella. Cada una se normaliza por su propio
  // percentil antes de compararlas, y se toma la mayor.
  const absoluta = toProbability(risingEdge(salience), 75, 0.3);
  const relativa = toProbability(relativeRise(salience, o.riseFloorPercentile), 75, 0.3);
  const onsetProb = absoluta.map((frame, f) => {
    const out = new Float64Array(N_KEYS);
    for (let k = 0; k < N_KEYS; k++) out[k] = Math.max(frame[k]!, relativa[f]![k]!);
    return out;
  });

  let peak = 0;
  for (const frame of salience) for (const v of frame) peak = Math.max(peak, v);

  const frameSec = 1 / frameRate;
  const graceFrames = Math.max(1, Math.round(o.onsetGraceSec * frameRate));
  const maxFrames = Math.round(o.maxDurationSec * frameRate);
  const notes: TranscribedNote[] = [];

  for (let key = 0; key < N_KEYS; key++) {
    const onsetCurve = onsetProb.map((f) => f[key]!);
    const frameCurve = frameProb.map((f) => f[key]!);

    for (const start of onsetFrames(onsetCurve, o.onsetThreshold, o.minRepeatSec, frameRate)) {
      // Permanencia: se busca desde el ataque hasta `onsetGraceSec` despues.
      let body = -1;
      const limit = Math.min(frameCurve.length, start + graceFrames + 1);
      for (let t = start; t < limit; t++) {
        if (frameCurve[t]! >= o.frameThreshold) {
          body = t;
          break;
        }
      }
      // Ataque sin cuerpo que lo confirme: un transitorio, no una nota.
      if (body < 0) continue;

      let end = body + 1;
      const hardLimit = Math.min(frameCurve.length, start + maxFrames);
      while (end < hardLimit && frameCurve[end]! >= o.frameThreshold) end += 1;

      // La nota se fecha en el ataque, no donde el nivel acaba de cruzar: el
      // ataque es lo que el oido situa en el tiempo, y es lo que debe cuadrar
      // con la rejilla al cuantizar.
      const durationSec = (end - start) * frameSec;
      if (durationSec < o.minDurationSec) continue;

      let hold = 0;
      for (let t = body; t < end; t++) hold += frameCurve[t]!;
      hold = end > body ? hold / (end - body) : 0;
      // La confianza combina las dos ramas: cuanto afirma el ataque y cuanto se
      // sostiene despues. Ataque claro sin cuerpo suele ser un golpe.
      const confidence = Math.sqrt(Math.max(0, onsetCurve[start]!) * Math.max(0, hold));
      if (confidence < o.minConfidence) continue;

      // Sin subida de energia cruda propia, la nota no se ha tocado: la
      // explica el parcial de otra. Se mira una ventana corta alrededor del
      // ataque, porque la derivada culmina a mitad de la subida.
      if (rawRise) {
        let rise = 0;
        let level = 0;
        for (let t = Math.max(0, start - 2); t <= Math.min(rawRise.length - 1, start + 2); t++) {
          rise = Math.max(rise, rawRise[t]![key]!);
          level = Math.max(level, raw![t]![key]!);
        }
        if (rise < o.rawRiseRatio * level) continue;
      }

      // Velocidad en escala de decibelios, 48 dB utiles de pianissimo a
      // fortissimo, que es el rango dinamico de un piano real.
      const level = salience[start]![key]!;
      const db = 20 * Math.log10(Math.max(level, 1e-12) / Math.max(peak, 1e-12));
      const velocityNorm = Math.min(1, Math.max(0, (db + 48) / 48));

      notes.push({
        midi: LOWEST_MIDI + key,
        onsetSec: Number((start * frameSec).toFixed(4)),
        offsetSec: Number((start * frameSec + durationSec).toFixed(4)),
        velocity: Math.round(1 + 126 * velocityNorm),
        confidence: Number(confidence.toFixed(4)),
      });
    }
  }

  notes.sort((a, b) => a.onsetSec - b.onsetSec || a.midi - b.midi);
  return limitPolyphony(mergeOverlappingUnisons(notes), o.maxPolyphony);
}

/**
 * Funde notas de la misma altura que se solapan.
 *
 * Una tecla no puede volver a sonar sin haberse soltado antes, asi que dos
 * notas iguales solapadas son fisicamente imposibles: es el detector que ha
 * disparado dos veces sobre el mismo golpe. No afecta a un trino, donde la
 * tecla si se suelta entre golpe y golpe y los intervalos no se solapan.
 */
function mergeOverlappingUnisons(notes: readonly TranscribedNote[]): TranscribedNote[] {
  const byPitch = new Map<number, TranscribedNote>();
  const out: TranscribedNote[] = [];
  for (const note of notes) {
    const previous = byPitch.get(note.midi);
    if (previous && note.onsetSec < previous.offsetSec) {
      previous.offsetSec = Math.max(previous.offsetSec, note.offsetSec);
      previous.velocity = Math.max(previous.velocity, note.velocity);
      previous.confidence = Math.max(previous.confidence, note.confidence);
      continue;
    }
    const copy = { ...note };
    byPitch.set(note.midi, copy);
    out.push(copy);
  }
  return out;
}

/**
 * Recorta los instantes con mas notas simultaneas de las posibles.
 *
 * Mas de doce a la vez en un piano casi siempre significa que el modelo ha
 * metido armonicos como notas. Se conservan las de mayor confianza: una nota
 * interna sobrante molesta menos al estudiante que una nota fantasma que la app
 * le exige tocar para seguir.
 */
function limitPolyphony(notes: TranscribedNote[], maxPolyphony: number): TranscribedNote[] {
  if (maxPolyphony <= 0 || notes.length === 0) return notes;
  const dropped = new Set<number>();

  for (let i = 0; i < notes.length; i++) {
    if (dropped.has(i)) continue;
    const note = notes[i]!;
    const overlapping: number[] = [];
    for (let j = 0; j < notes.length; j++) {
      if (dropped.has(j)) continue;
      const other = notes[j]!;
      if (other.onsetSec < note.offsetSec && other.offsetSec > note.onsetSec) overlapping.push(j);
    }
    if (overlapping.length <= maxPolyphony) continue;
    overlapping.sort((a, b) => notes[a]!.confidence - notes[b]!.confidence);
    for (const j of overlapping.slice(0, overlapping.length - maxPolyphony)) dropped.add(j);
  }

  return notes.filter((_, i) => !dropped.has(i));
}

/** Transcribe audio completo a notas, tempo y tonalidad. */
export async function transcribeAudio(
  audio: Float32Array | Float64Array,
  sampleRate: number,
  options: Partial<TranscribeOptions> = {},
): Promise<BrowserTranscription> {
  const o = { ...DEFAULT_TRANSCRIBE_OPTIONS, ...options };
  const { salience, raw, frameRate, durationSec } = await analyseSalience(
    audio,
    sampleRate,
    options,
  );
  const notes = decodeNotes(salience, frameRate, options, raw);
  await o.onProgress?.(0.98);

  const tempo = estimateTempo(notes);
  const key = estimateKey(
    notes.map((n) => ({ midi: n.midi, durationSec: n.offsetSec - n.onsetSec })),
  );

  await o.onProgress?.(1);
  return {
    notes,
    tempoBpm: tempo.tempoBpm,
    // Sin analisis metrico propio se asume 4/4, que es lo que es la inmensa
    // mayoria del repertorio con el que alguien empieza. El servicio si lo
    // estima; esto no finge hacerlo.
    timeSignature: [4, 4],
    downbeatOffsetSec: tempo.downbeatOffsetSec,
    keyRoot: key.root,
    keyIsMinor: key.isMinor,
    durationSec,
  };
}
