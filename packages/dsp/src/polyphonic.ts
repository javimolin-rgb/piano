/**
 * Estimacion polifonica de altura sobre el espectro de magnitud.
 *
 * El problema
 * -----------
 * Una nota de piano no produce una frecuencia: produce una serie de parciales.
 * Un Do4 (261.6 Hz) tiene energia en 261.6, 523.3, 784.9, 1046.5 Hz... Dos
 * problemas se siguen de ahi:
 *
 *   - Un solo Do4 pone energia justo donde estarian los fundamentales del Do5,
 *     del Sol5 y del Do6. Un detector que busque picos y los traduzca a notas
 *     inventa tres notas que nadie ha tocado.
 *   - En un acorde los parciales se solapan. En Do-Mi-Sol, el 3er parcial del
 *     Do cae a 784.9 Hz y el fundamental del Sol a 784.0: a 2 cents uno del
 *     otro. No se pueden separar por frecuencia.
 *
 * La solucion es no razonar nota a nota sino por *saliencia*: para cada una de
 * las 88 teclas se mide cuanta evidencia hay de su serie armonica completa, y
 * luego se extraen las notas de una en una, restando del espectro la huella de
 * cada nota aceptada antes de buscar la siguiente.
 *
 * Saliencia
 * ---------
 *     S(m) = sum_{k=1..K} w_k * A(f_k(m))
 *
 * con A la amplitud observada alrededor del parcial k, y pesos w_k = 1/k^alpha
 * decrecientes, porque en un piano la energia se concentra en los primeros
 * parciales y los altos son cada vez mas ruido.
 *
 * Inarmonicidad
 * -------------
 * Las cuerdas de un piano son rigidas, asi que sus parciales no caen en
 * multiplos exactos sino en
 *
 *     f_k = k * f0 * sqrt(1 + B * k^2)
 *
 * donde B es el coeficiente de inarmonicidad, del orden de 1e-4 en el centro
 * del teclado y bastante mayor en el bajo (cuerdas cortas y gruesas). Con
 * B = 1e-4 el 8o parcial esta 5.5 cents alto; con B = 5e-4, 27 cents. Buscar
 * los parciales en multiplos exactos hace que a partir del 5o o 6o se busque
 * en el sitio equivocado y la saliencia se hunda. Por eso la ventana de
 * busqueda de cada parcial se ensancha con k siguiendo esa formula.
 *
 * Errores de octava
 * -----------------
 * Son el modo de fallo clasico, y los dos sentidos se tratan distinto porque no
 * son simetricos:
 *
 *   - Octava arriba: los parciales de 2*f0 son el subconjunto par de los de f0,
 *     asi que siempre hay evidencia aparente. Se neutraliza con la extraccion
 *     iterativa: cuando f0 ya se ha aceptado y restado, a 2*f0 no le queda nada.
 *   - Octava abajo: los parciales impares de f0/2 (f0/2, 3f0/2, 5f0/2) no estan
 *     en la serie de f0. Si una nota candidata no muestra energia en sus
 *     parciales impares, es una octava inventada y se rechaza.
 */

import { midiToFreq, PIANO_HIGHEST_MIDI, PIANO_LOWEST_MIDI } from "@anything-piano/core";

export interface SalienceOptions {
  /** Cuantos parciales se suman por nota. */
  harmonicCount: number;
  /** Exponente del peso w_k = 1/k^alpha. */
  harmonicDecay: number;
  /**
   * Coeficiente de inarmonicidad usado para ensanchar la ventana de busqueda.
   * Es un valor conservador que cubre el centro del teclado; el bajo, donde es
   * mayor, queda protegido por el ensanchado proporcional a k.
   */
  inharmonicity: number;
  /** Semitono minimo de tolerancia al buscar un parcial, en cents. */
  baseToleranceCents: number;
  /** Nota mas grave considerada. */
  lowestMidi: number;
  /** Nota mas aguda considerada. */
  highestMidi: number;
}

export const DEFAULT_SALIENCE_OPTIONS: SalienceOptions = {
  harmonicCount: 8,
  harmonicDecay: 0.6,
  inharmonicity: 2e-4,
  baseToleranceCents: 35,
  lowestMidi: PIANO_LOWEST_MIDI,
  highestMidi: PIANO_HIGHEST_MIDI,
};

/**
 * Frecuencia del parcial k de una nota, con inarmonicidad.
 *
 * @param k 1 = fundamental.
 */
export function partialFrequency(f0: number, k: number, inharmonicity: number): number {
  return k * f0 * Math.sqrt(1 + inharmonicity * k * k);
}

/**
 * Desviacion en cents del parcial k por efecto de la inarmonicidad.
 *
 * Sale directamente de f_k = k*f0*sqrt(1 + B*k^2): el factor sqrt es la
 * desviacion respecto al multiplo exacto.
 */
function inharmonicCents(k: number, inharmonicity: number): number {
  return 1200 * Math.log2(Math.sqrt(1 + inharmonicity * k * k));
}

/**
 * Amplitud observada alrededor de una frecuencia objetivo.
 *
 * Se toma el maximo dentro de una ventana de +-`toleranceCents`, no el valor
 * del bin mas cercano: con ventana de Hann la energia de una sinusoide se
 * reparte entre bins vecinos, y la afinacion real del piano nunca coincide
 * exactamente con la rejilla de la FFT.
 */
function amplitudeNear(
  spectrum: Readonly<Float64Array>,
  freq: number,
  binHz: number,
  toleranceCents: number,
): number {
  const loHz = freq * Math.pow(2, -toleranceCents / 1200);
  const hiHz = freq * Math.pow(2, toleranceCents / 1200);
  const lo = Math.max(1, Math.floor(loHz / binHz));
  const hi = Math.min(spectrum.length - 1, Math.ceil(hiHz / binHz));
  let max = 0;
  for (let i = lo; i <= hi; i++) {
    const v = spectrum[i]!;
    if (v > max) max = v;
  }
  return max;
}

/**
 * Calcula la saliencia de cada nota del rango.
 *
 * @param spectrum espectro de magnitud (bins 0..N/2).
 * @param sampleRate frecuencia de muestreo.
 * @param fftSize tamano de la FFT que produjo el espectro.
 * @returns array indexado por (midi - lowestMidi).
 */
export function computeSalience(
  spectrum: Readonly<Float64Array>,
  sampleRate: number,
  fftSize: number,
  options: Partial<SalienceOptions> = {},
  a4 = 440,
): Float64Array {
  const o = { ...DEFAULT_SALIENCE_OPTIONS, ...options };
  const binHz = sampleRate / fftSize;
  const nyquist = sampleRate / 2;
  const count = o.highestMidi - o.lowestMidi + 1;
  const salience = new Float64Array(count);

  for (let m = o.lowestMidi; m <= o.highestMidi; m++) {
    const f0 = midiToFreq(m, a4);
    let sum = 0;
    let weightUsed = 0;

    for (let k = 1; k <= o.harmonicCount; k++) {
      const fk = partialFrequency(f0, k, o.inharmonicity);
      if (fk >= nyquist) break;
      // La tolerancia crece con k para absorber la desviacion por
      // inarmonicidad, que es justo la que predice la formula de arriba.
      const tolerance = o.baseToleranceCents + inharmonicCents(k, o.inharmonicity);
      const w = 1 / Math.pow(k, o.harmonicDecay);
      sum += w * amplitudeNear(spectrum, fk, binHz, tolerance);
      weightUsed += w;
    }

    // Se normaliza por el peso efectivamente usado, para que las notas agudas
    // (cuyos parciales altos se salen de Nyquist y no se suman) no queden
    // sistematicamente por debajo de las graves.
    salience[m - o.lowestMidi] = weightUsed > 0 ? sum / weightUsed : 0;
  }

  return salience;
}

export interface DetectedPitch {
  midi: number;
  /**
   * Saliencia relativa a la nota mas fuerte del acorde, en [0,1]. Es una medida
   * de *peso dentro de la mezcla*, no de certeza: la nota mas floja de un acorde
   * real puede quedar en 0.2 y ser perfectamente cierta.
   */
  strength: number;
  /**
   * Certeza de que la nota existe, en [0,1].
   *
   * Se distingue de `strength` a proposito, porque son preguntas distintas.
   * `strength` dice cuanto pesa la nota en la mezcla; `confidence` dice cuanto
   * hay que fiarse de ella. El emparejador filtra por esta segunda: si usara la
   * primera, descartaria la nota mas floja de todo acorde real.
   *
   * Se calibra de modo que una nota justo en el umbral de deteccion valga 0.5 y
   * una que domina la mezcla valga 1, que es el convenio que espera el
   * `minConfidence` del emparejador.
   */
  confidence: number;
  /** Desviacion respecto al temperamento igual, en cents. */
  centsOffset: number;
}

export interface ExtractionOptions extends SalienceOptions {
  /** Maximo de notas simultaneas que se intentan extraer. */
  maxPolyphony: number;
  /**
   * Saliencia minima relativa al maximo para aceptar una nota, en [0,1].
   * Sube el umbral y se pierden notas debiles del acorde; bajalo y entran
   * armonicos como notas fantasma.
   */
  relativeThreshold: number;
  /**
   * Fraccion de la amplitud de cada parcial que se resta al aceptar una nota.
   * Menor que 1 porque los parciales se comparten entre notas del acorde:
   * restar el 100% borraria la evidencia de una nota que de verdad esta ahi.
   */
  subtractionFactor: number;
  /**
   * Evidencia minima en los parciales impares, relativa a la del fundamental,
   * para aceptar una nota una octava por debajo de otra ya detectada.
   */
  oddHarmonicRatio: number;
  /**
   * Exponente beta del modelo de decaimiento de parciales, modelo_k = G/k^beta.
   *
   * En un piano real ronda 1.0-1.5 y depende del registro y del instrumento. El
   * valor exacto importa poco porque la ganancia G se estima por mediana, que
   * absorbe un desajuste moderado del exponente.
   */
  partialDecayExponent: number;
}

export const DEFAULT_EXTRACTION_OPTIONS: ExtractionOptions = {
  ...DEFAULT_SALIENCE_OPTIONS,
  maxPolyphony: 10,
  relativeThreshold: 0.18,
  subtractionFactor: 0.9,
  oddHarmonicRatio: 0.12,
  partialDecayExponent: 1.0,
};

/**
 * Extrae las notas presentes en un espectro, de la mas fuerte a la mas debil.
 *
 * El bucle es: tomar la nota de mayor saliencia, comprobar que no es un error
 * de octava, aceptarla, restar su huella armonica del espectro y repetir.
 * Restar es lo que impide que el 2o parcial de la nota aceptada se convierta en
 * una nota una octava mas arriba.
 */
export function extractPitches(
  spectrum: Readonly<Float64Array>,
  sampleRate: number,
  fftSize: number,
  options: Partial<ExtractionOptions> = {},
  a4 = 440,
): DetectedPitch[] {
  const o = { ...DEFAULT_EXTRACTION_OPTIONS, ...options };
  const binHz = sampleRate / fftSize;
  const nyquist = sampleRate / 2;

  // Copia de trabajo: la extraccion iterativa la va vaciando.
  const residual = Float64Array.from(spectrum);
  const detected: DetectedPitch[] = [];
  /** Notas ya aceptadas o descartadas: no se vuelven a considerar. */
  const resolved = new Set<number>();
  let firstStrength = 0;

  for (let iter = 0; iter < o.maxPolyphony; iter++) {
    const salience = computeSalience(residual, sampleRate, fftSize, o, a4);

    let bestIdx = -1;
    let bestVal = 0;
    for (let i = 0; i < salience.length; i++) {
      // Una nota ya resuelta no puede volver a ganar: sin esto, la resta parcial
      // deja residuo suficiente para que la misma altura se reporte dos veces.
      if (resolved.has(o.lowestMidi + i)) continue;
      if (salience[i]! > bestVal) {
        bestVal = salience[i]!;
        bestIdx = i;
      }
    }
    if (bestIdx < 0 || bestVal <= 0) break;

    if (iter === 0) firstStrength = bestVal;
    const relative = firstStrength > 0 ? bestVal / firstStrength : 0;
    if (relative < o.relativeThreshold) break;

    const midi = o.lowestMidi + bestIdx;
    const f0 = midiToFreq(midi, a4);

    // --- Rechazo de octava inferior fantasma -------------------------
    // Si ya hay una nota detectada una octava por encima, esta solo es real si
    // sus parciales impares (que la de arriba no puede explicar) tienen
    // energia propia.
    const hasOctaveAbove = detected.some((d) => d.midi === midi + 12);
    if (hasOctaveAbove) {
      const fundamental = amplitudeNear(spectrum, f0, binHz, o.baseToleranceCents);
      let oddEnergy = 0;
      let oddCount = 0;
      for (const k of [3, 5, 7]) {
        const fk = partialFrequency(f0, k, o.inharmonicity);
        if (fk >= nyquist) break;
        oddEnergy += amplitudeNear(
          spectrum,
          fk,
          binHz,
          o.baseToleranceCents + inharmonicCents(k, o.inharmonicity),
        );
        oddCount += 1;
      }
      const oddMean = oddCount > 0 ? oddEnergy / oddCount : 0;
      const reference = Math.max(fundamental, 1e-12);
      if (oddMean / reference < o.oddHarmonicRatio) {
        // Es un eco de la octava de arriba: se descarta y se sigue buscando.
        resolved.add(midi);
        continue;
      }
    }

    detected.push({
      midi,
      strength: relative,
      confidence: salienceToConfidence(relative, o.relativeThreshold),
      centsOffset: refineCents(spectrum, f0, binHz, o),
    });
    resolved.add(midi);

    subtractHarmonics(residual, spectrum, f0, binHz, nyquist, o, o.subtractionFactor);
  }

  return detected;
}

/**
 * Resta del espectro la contribucion estimada de una nota aceptada.
 *
 * Por que no basta con vaciar los bins
 * ------------------------------------
 * La version ingenua (quitar una fraccion fija de lo que haya en cada parcial)
 * funciona para una nota sola, pero destruye justo la informacion que permite
 * oir una octava real. Si suenan Do4 y Do5, los parciales 2, 4, 6 y 8 del Do4
 * coinciden con los parciales 1, 2, 3 y 4 del Do5: vaciarlos borra la evidencia
 * del Do5 y el detector reporta una sola nota.
 *
 * Que se hace en su lugar
 * -----------------------
 * Se estima cuanta energia *le corresponde* a la nota aceptada en cada parcial
 * y se resta solo eso. El modelo es un decaimiento suave
 *
 *     modelo_k = G / k^beta
 *
 * y la ganancia G se estima de forma robusta, con la mediana de G_k = A_k * k^beta
 * sobre los parciales observados. La mediana es la clave: en Do4 + Do5 los
 * parciales impares del Do4 (1, 3, 5, 7) son suyos y solo suyos, mientras que
 * los pares estan inflados por el Do5. Siendo mayoria los que estan limpios, la
 * mediana se ajusta a ellos y el modelo *subestima* los pares, que es
 * exactamente lo que se busca: al restar queda en los pares el excedente, que es
 * la huella del Do5.
 *
 * Con una nota sola, en cambio, todos los parciales encajan en el modelo y la
 * resta los vacia, de modo que la octava fantasma desaparece.
 */
function subtractHarmonics(
  residual: Float64Array,
  observed: Readonly<Float64Array>,
  f0: number,
  binHz: number,
  nyquist: number,
  o: ExtractionOptions,
  factor: number,
): void {
  const beta = o.partialDecayExponent;

  // Estimacion robusta de la ganancia del modelo.
  const gains: number[] = [];
  for (let k = 1; k <= o.harmonicCount; k++) {
    const fk = partialFrequency(f0, k, o.inharmonicity);
    if (fk >= nyquist) break;
    const tolerance = o.baseToleranceCents + inharmonicCents(k, o.inharmonicity);
    const amp = amplitudeNear(observed, fk, binHz, tolerance);
    if (amp > 0) gains.push(amp * Math.pow(k, beta));
  }
  if (gains.length === 0) return;
  gains.sort((a, b) => a - b);
  const gain = gains[gains.length >> 1]!;

  for (let k = 1; k <= o.harmonicCount; k++) {
    const fk = partialFrequency(f0, k, o.inharmonicity);
    if (fk >= nyquist) break;
    const tolerance = o.baseToleranceCents + inharmonicCents(k, o.inharmonicity);
    const modelled = (gain / Math.pow(k, beta)) * factor;

    const loHz = fk * Math.pow(2, -tolerance / 1200);
    const hiHz = fk * Math.pow(2, tolerance / 1200);
    const lo = Math.max(1, Math.floor(loHz / binHz));
    const hi = Math.min(residual.length - 1, Math.ceil(hiHz / binHz));
    for (let i = lo; i <= hi; i++) {
      residual[i] = Math.max(0, residual[i]! - modelled);
    }
  }
}

/**
 * Afina la medida de la altura a nivel de cents.
 *
 * Se busca el bin de mayor amplitud alrededor del fundamental y se interpola
 * una parabola con sus vecinos, lo que situa el pico muy por debajo de la
 * resolucion de un bin. Sirve para avisar de que el piano esta desafinado, no
 * para decidir que nota es: esa decision ya la tomo la saliencia.
 */
function refineCents(
  spectrum: Readonly<Float64Array>,
  f0: number,
  binHz: number,
  o: ExtractionOptions,
): number {
  const loHz = f0 * Math.pow(2, -o.baseToleranceCents / 1200);
  const hiHz = f0 * Math.pow(2, o.baseToleranceCents / 1200);
  const lo = Math.max(1, Math.floor(loHz / binHz));
  const hi = Math.min(spectrum.length - 2, Math.ceil(hiHz / binHz));

  let peak = lo;
  for (let i = lo; i <= hi; i++) {
    if (spectrum[i]! > spectrum[peak]!) peak = i;
  }
  if (peak <= 0 || peak >= spectrum.length - 1) return 0;

  const denom = spectrum[peak - 1]! - 2 * spectrum[peak]! + spectrum[peak + 1]!;
  const delta =
    Math.abs(denom) < 1e-20
      ? 0
      : Math.max(-0.5, Math.min(0.5, (0.5 * (spectrum[peak - 1]! - spectrum[peak + 1]!)) / denom));

  const measuredHz = (peak + delta) * binHz;
  if (measuredHz <= 0) return 0;
  return 1200 * Math.log2(measuredHz / f0);
}

/**
 * Traduce saliencia relativa a certeza.
 *
 * Mapea linealmente [umbral, 1] sobre [0.5, 1]: una nota que apenas pasa el
 * umbral de deteccion sale con 0.5, y la nota dominante con 1. Asi el
 * `minConfidence` del emparejador, que vale 0.5 por defecto, significa
 * "acepta lo que el detector da por bueno" en lugar de "acepta solo lo mas
 * fuerte del acorde".
 */
export function salienceToConfidence(relative: number, threshold: number): number {
  if (relative < threshold) return 0;
  const span = Math.max(1e-6, 1 - threshold);
  return Math.min(1, 0.5 + 0.5 * ((relative - threshold) / span));
}
