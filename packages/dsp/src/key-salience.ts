/**
 * Extraccion de notas a partir de la energia por tecla de la CQT.
 *
 * Es el mismo procedimiento que usa el servicio de transcripcion, portado aqui
 * para que la app identifique en vivo con el criterio ya medido en vez de con
 * uno propio. Un solo algoritmo, no dos.
 *
 * El bucle
 * --------
 * Por fotograma, hasta `maxPolyphony` veces:
 *
 *     saliencia  = suma ponderada de la energia en los parciales de cada tecla
 *     candidata  = la tecla mas saliente que quede
 *     si esta por debajo del suelo relativo al primer pico   -> parar
 *     si es faldon de un vecino                              -> descartar
 *     si no tiene fundamental propio                         -> descartar
 *     aceptar, y restar su huella de la energia
 *
 * Los cuatro criterios
 * --------------------
 * Todo lo anterior es estandar. Lo que da la precision son cuatro criterios que
 * salieron de medir por que aparecia cada nota falsa, no de razonar:
 *
 *  1. **Suelo absoluto de audibilidad.** Todo el resto del criterio es relativo
 *     al fotograma: se toma el pico y se aceptan las candidatas que no esten
 *     demasiado por debajo. En un fotograma con musica funciona; en uno casi
 *     mudo el "pico" es ruido de fondo, y medido contra si mismo el ruido sale
 *     sobresaliente. El sintoma era inconfundible: notas graves inventadas con
 *     confianza alta y velocidad 1, el fondo del rango dinamico.
 *
 *  2. **Prueba de tonalidad.** El suelo anterior se mide contra el nivel de la
 *     propia señal, y eso deja un hueco: en una grabacion que es toda ruido, el
 *     ruido es su propia referencia. Lo que distingue una nota del ruido no es
 *     el nivel sino la concentracion -- una nota concentra su energia en unas
 *     pocas teclas, el ruido la reparte entre las 88. Medido como pico/mediana:
 *     ruido blanco 4-7, nota con ruido 112, acorde 167, nota sola 796.
 *
 *  3. **Filtro de faldon.** Una linea espectral no cae a plomo fuera de su bin,
 *     y al soltar la tecla la nota cambia de amplitud dentro de la ventana, lo
 *     que la ensancha todavia mas. Lo que decide el umbral es una medida, no un
 *     razonamiento: sobre los bins estrechos de la CQT el faldon de una nota
 *     sola llega como mucho al **1,4 %** de ella, mientras que en un par de
 *     semitonos realmente tocados la mas floja no baja del **98 %** de la otra.
 *     Dos ordenes de magnitud de separacion. Un barrido sobre toda la bateria
 *     -- 72 teclas sueltas, 71 pares contiguos y 17 casos dificiles -- da el
 *     optimo en **0,12**: ocho veces y media por encima del faldon medido, y
 *     con sitio de sobra para que una de las dos notas suene ocho veces mas
 *     floja que la otra, que es lo que pasa tocando de verdad. El 0,9 que traia
 *     el modelo sobre FFT rechazaba pares reales: dos notas que difieren un
 *     14 %, cosa corriente, no pasaban.
 *
 *  4. **El fundamental se exige.** Los parciales solo suben, asi que el bin
 *     fundamental de una nota no puede haberlo llenado ninguna nota mas aguda.
 *     Mirar en su lugar los parciales impares falla en cuanto hay un acorde: en
 *     Do mayor el 3er parcial del Do3 fantasma cae sobre el Sol4 realmente
 *     tocado, y el fantasma pasa con evidencia prestada.
 *
 * El limite de la octava, y por que se mira el ataque
 * ---------------------------------------------------
 * Hay un caso que un fotograma aislado **no** puede resolver: una octava. Si
 * suena un Do4 y se añade un Do5, el 2o parcial del Do4 ya estaba exactamente
 * donde esta el fundamental del Do5. Se midio si el excedente delata al Do5, y
 * no lo hace: observado/predicho da 1,00-1,69 cuando el Do5 esta de verdad y
 * 1,00-1,20 cuando no, rangos solapados. No es un defecto del umbral: en estado
 * estacionario la informacion no esta.
 *
 * Donde si esta es en el **ataque**. Una nota que se acaba de pulsar añade
 * energia que antes no estaba, asi que pasando la energia *incremental*
 * -- lo que ha aparecido desde el fotograma anterior -- el Do5 nuevo se ve
 * perfectamente aunque el Do4 lleve sonando un rato. Es ademas justo la
 * pregunta que le interesa al modo espera: no "que esta sonando" sino "que
 * acaba de tocar el alumno". Para eso esta el parametro `previous`.
 *
 * Lo que sigue sin resolverse es una octava pulsada en el **mismo instante**,
 * donde no hay fotograma anterior que reste. Esta medido y documentado abajo.
 */

export interface KeySalienceOptions {
  /** Cuantos parciales se suman por tecla. */
  harmonicCount: number;
  /** Exponente del peso w_k = 1/k^alpha. */
  harmonicDecay: number;
  /** Coeficiente de inarmonicidad, para situar cada parcial en su tecla. */
  inharmonicity: number;
  /** Maximo de notas que se intentan explicar por fotograma. */
  maxPolyphony: number;
  /** Saliencia minima relativa al primer pico del fotograma. */
  cancellationFloor: number;
  /** Fraccion de la contribucion modelada que se resta al aceptar una nota. */
  subtractionFactor: number;
  /** Exponente beta del modelo de decaimiento de parciales, G/k^beta. */
  partialDecayExponent: number;
  /** Evidencia propia minima, relativa a la de la nota que la explicaria. */
  subharmonicEvidenceRatio: number;
  /**
   * Energia minima de un semitono relativa a su bin contiguo para contarlo como
   * nota y no como faldon. Medido: faldon <= 1,4 %, par real >= 98 %.
   */
  neighbourRatio: number;
  /** Energia minima relativa al nivel de referencia. Unico criterio absoluto. */
  audibilityFloor: number;
  /** Concentracion minima (pico/mediana) para contar como musica y no ruido. */
  tonalityRatio: number;
  /** Primera tecla cuyo fundamental la ventana puede resolver. */
  floorKey: number;
  /**
   * Tecla mas grave que puede *elegirse* como nota en esta pasada.
   *
   * No es lo mismo que `floorKey`, que es un limite del nucleo. Esta es un
   * limite de **tiempo**: el atomo de la tecla k dura Q*SR/f_k muestras, asi
   * que una nota recien pulsada todavia no ha llenado el atomo de las teclas
   * graves. Analizarlas igual no da un resultado peor sino basura: medido con
   * un La2 de 110 Hz, cuyo atomo dura 467 ms, analizado a los 150 ms salian
   * cuatro notas -- la correcta, sus dos vecinas y su octava -- porque el pico
   * esta tan emborronado que el filtro de faldon ya no distingue una forma de
   * otra. Las teclas que aun no tienen evidencia se excluyen y se vuelven a
   * mirar en una segunda pasada, cuando si la tienen.
   *
   * Siguen contando como parciales de las teclas que si se consideran.
   */
  minSelectableKey: number;
  /** Tecla mas aguda que puede elegirse. Para la segunda pasada. */
  maxSelectableKey: number;
}

export const DEFAULT_KEY_SALIENCE_OPTIONS: KeySalienceOptions = {
  harmonicCount: 6,
  harmonicDecay: 0.6,
  inharmonicity: 2e-4,
  maxPolyphony: 10,
  cancellationFloor: 0.12,
  subtractionFactor: 0.9,
  partialDecayExponent: 1.0,
  subharmonicEvidenceRatio: 0.1,
  neighbourRatio: 0.12,
  audibilityFloor: 0.0025,
  tonalityRatio: 20.0,
  floorKey: 16,
  minSelectableKey: 0,
  maxSelectableKey: Number.POSITIVE_INFINITY,
};

export interface KeyHit {
  /** Indice de tecla, 0 = la mas grave del rango. */
  key: number;
  /** Saliencia absoluta de la tecla. */
  salience: number;
  /** Saliencia relativa al primer pico del fotograma, en [0,1]. */
  relative: number;
}

/**
 * Desplazamiento en teclas de cada parcial, y su peso.
 *
 * En escala logaritmica de alturas el parcial k esta 12*log2(k) semitonos por
 * encima del fundamental, mas la correccion por inarmonicidad.
 */
export function partialOffsets(
  harmonicCount: number,
  harmonicDecay: number,
  inharmonicity: number,
): Array<{ offset: number; weight: number }> {
  const out: Array<{ offset: number; weight: number }> = [];
  for (let k = 1; k <= harmonicCount; k++) {
    const factor = k * Math.sqrt(1 + inharmonicity * k * k);
    out.push({
      offset: Math.round(12 * Math.log2(factor)),
      weight: 1 / Math.pow(k, harmonicDecay),
    });
  }
  return out;
}

function salienceVector(
  energy: Readonly<Float64Array>,
  offsets: ReadonlyArray<{ offset: number; weight: number }>,
  totalWeight: number,
  out: Float64Array,
): void {
  const n = energy.length;
  out.fill(0);
  for (const { offset, weight } of offsets) {
    if (offset >= n) continue;
    for (let i = 0; i + offset < n; i++) {
      out[i] = out[i]! + weight * energy[i + offset]!;
    }
  }
  for (let i = 0; i < n; i++) out[i] = out[i]! / totalWeight;
}

/** Mediana de los valores estrictamente positivos. 0 si no hay ninguno. */
function positiveMedian(values: Readonly<Float64Array>): number {
  const pos: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v > 0) pos.push(v);
  }
  if (pos.length === 0) return 0;
  pos.sort((a, b) => a - b);
  return pos[pos.length >> 1]!;
}

/**
 * Criterio 2: un fotograma es tonal si su energia esta concentrada.
 *
 * Es la entropia espectral de toda la vida, calculada con el estadistico mas
 * barato que sirve.
 */
export function isTonal(observed: Readonly<Float64Array>, tonalityRatio: number): boolean {
  let peak = 0;
  for (let i = 0; i < observed.length; i++) if (observed[i]! > peak) peak = observed[i]!;
  if (peak <= 0) return false;
  const median = positiveMedian(observed);
  if (median <= 0) return true;
  return peak / median >= tonalityRatio;
}

/** Criterio 3: la candidata esta dominada por un bin contiguo. */
function isSpectralSkirt(
  observed: Readonly<Float64Array>,
  key: number,
  neighbourRatio: number,
): boolean {
  const own = observed[key]!;
  for (const n of [key - 1, key + 1]) {
    if (n < 0 || n >= observed.length) continue;
    if (own < neighbourRatio * observed[n]!) return true;
  }
  return false;
}

/** Criterio 4: la candidata no es el eco subarmonico de otra ya aceptada. */
function hasIndependentEvidence(
  observed: Readonly<Float64Array>,
  key: number,
  accepted: Uint8Array,
  o: KeySalienceOptions,
): boolean {
  const n = observed.length;
  let explainer = -1;
  for (const d of [12, 19, 24]) {
    const q = key + d;
    if (q < n && accepted[q] === 1 && observed[q]! > 0) {
      explainer = q;
      break;
    }
  }
  // Nadie mas aguda ya aceptada puede explicarla: no es un eco.
  if (explainer < 0) return true;

  const needed = o.subharmonicEvidenceRatio * observed[explainer]!;

  // Los parciales solo suben, asi que el bin del fundamental es evidencia que
  // ninguna nota mas aguda puede haber puesto ahi.
  if (key >= o.floorKey) return observed[key]! >= needed;

  // Por debajo del piso de la CQT el fundamental vale cero por construccion.
  // Ahi, y solo ahi, se recurre a los parciales impares, exigiendo los dos.
  const traces: number[] = [];
  for (const d of [19, 28]) if (key + d < n) traces.push(observed[key + d]!);
  return traces.length > 0 && traces.every((x) => x >= needed);
}

/**
 * Extrae las teclas que suenan en un fotograma de energia por tecla.
 *
 * @param perKey energia por tecla, ya colapsada desde la CQT.
 * @param reference nivel de referencia contra el que se mide la audibilidad.
 *   Offline es el percentil 99,9 de toda la grabacion; en vivo, el pico
 *   reciente. Si es 0 se usa el pico del propio fotograma, que desactiva el
 *   criterio absoluto.
 * @param previous energia por tecla de un fotograma anterior a este ataque. Si
 *   se da, se analiza lo que ha **aparecido** desde entonces en vez del total,
 *   que es lo que permite oir una nota nueva por encima de otra que ya sonaba.
 */
export function extractKeys(
  perKey: Readonly<Float64Array>,
  reference: number,
  options: Partial<KeySalienceOptions> = {},
  previous?: Readonly<Float64Array>,
): KeyHit[] {
  const o = { ...DEFAULT_KEY_SALIENCE_OPTIONS, ...options };
  const n = perKey.length;
  const hits: KeyHit[] = [];

  // Energia incremental: lo que no estaba antes. Se recorta a cero porque una
  // nota que se apaga no es informacion sobre lo que se acaba de tocar.
  let observed = perKey;
  if (previous && previous.length === n) {
    const delta = new Float64Array(n);
    for (let i = 0; i < n; i++) delta[i] = Math.max(0, perKey[i]! - previous[i]!);
    observed = delta;
  }

  let peak = 0;
  for (let i = 0; i < n; i++) if (observed[i]! > peak) peak = observed[i]!;
  const audibleFloor = (reference > 0 ? reference : peak) * o.audibilityFloor;

  // Criterio 1 y 2: silencio, o ruido.
  if (peak <= audibleFloor) return hits;
  if (!isTonal(observed, o.tonalityRatio)) return hits;

  const offsets = partialOffsets(o.harmonicCount, o.harmonicDecay, o.inharmonicity);
  const totalWeight = offsets.reduce((s, p) => s + p.weight, 0);

  const residual = Float64Array.from(observed);
  const salience = new Float64Array(n);
  // `resolved` es "ya considerada"; `accepted` es "de verdad suena". Mantenerlas
  // separadas importa: una tecla rechazada por faldon quedaba marcada y luego
  // el criterio 4 la aceptaba como explicacion legitima de la siguiente,
  // encadenando fantasmas.
  const resolved = new Uint8Array(n);
  const accepted = new Uint8Array(n);
  let firstPeak = 0;

  for (let iter = 0; iter < o.maxPolyphony; iter++) {
    salienceVector(residual, offsets, totalWeight, salience);

    let best = -1;
    let bestVal = 0;
    for (let i = 0; i < n; i++) {
      if (resolved[i] === 1) continue;
      if (i < o.minSelectableKey || i > o.maxSelectableKey) continue;
      if (salience[i]! > bestVal) {
        bestVal = salience[i]!;
        best = i;
      }
    }
    if (best < 0 || bestVal <= 0) break;

    if (observed[best]! <= audibleFloor) {
      resolved[best] = 1;
      continue;
    }
    if (firstPeak === 0) firstPeak = bestVal;
    else if (bestVal < firstPeak * o.cancellationFloor) break;

    if (isSpectralSkirt(observed, best, o.neighbourRatio)) {
      resolved[best] = 1;
      continue;
    }
    if (!hasIndependentEvidence(observed, best, accepted, o)) {
      resolved[best] = 1;
      continue;
    }

    hits.push({ key: best, salience: bestVal, relative: firstPeak > 0 ? bestVal / firstPeak : 0 });
    resolved[best] = 1;
    accepted[best] = 1;

    subtractPartials(residual, observed, best, offsets, o);
  }

  return hits;
}

/**
 * Resta la contribucion estimada de una nota aceptada.
 *
 * La ganancia se estima con la **mediana** de G_k = A_k * k^beta, y esa
 * eleccion es la que permite que una octava realmente tocada sobreviva: en
 * Do4 + Do5 los parciales impares del Do4 son suyos y solo suyos, son mayoria,
 * la mediana se ajusta a ellos, y el excedente que queda en los pares delata al
 * Do5. Con una media, el Do5 arrastraria la estimacion y el Do4 se restaria de
 * mas, borrandolo.
 */
function subtractPartials(
  residual: Float64Array,
  observed: Readonly<Float64Array>,
  key: number,
  offsets: ReadonlyArray<{ offset: number; weight: number }>,
  o: KeySalienceOptions,
): void {
  const n = residual.length;
  const beta = o.partialDecayExponent;

  const gains: number[] = [];
  for (let k = 1; k <= offsets.length; k++) {
    const idx = key + offsets[k - 1]!.offset;
    if (idx >= n) break;
    const amp = observed[idx]!;
    if (amp > 0) gains.push(amp * Math.pow(k, beta));
  }
  if (gains.length === 0) return;
  gains.sort((a, b) => a - b);
  const gain = gains[gains.length >> 1]!;

  for (let k = 1; k <= offsets.length; k++) {
    const idx = key + offsets[k - 1]!.offset;
    if (idx >= n) break;
    const modelled = (gain / Math.pow(k, beta)) * o.subtractionFactor;
    residual[idx] = Math.max(0, residual[idx]! - modelled);
  }
}
