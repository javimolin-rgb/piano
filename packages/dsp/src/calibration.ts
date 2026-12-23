/**
 * Calibracion de latencia y de afinacion.
 *
 * Son los dos ajustes que deciden si la app "entiende" al piano que tiene
 * delante, y los dos se miden una vez en lugar de suponerse.
 *
 * Latencia
 * --------
 * Entre que la cuerda suena y la app lo sabe hay una cadena: el buffer de
 * entrada del sistema, la ventana de analisis, la confirmacion del ataque. Suma
 * entre 60 y 200 ms segun el dispositivo. Es un retardo casi *constante*, y esa
 * es la clave: un retardo constante se compensa restandolo, y lo que queda es
 * solo el jitter, que es de pocos milisegundos.
 *
 * La alternativa, ensanchar las ventanas de tolerancia hasta que quepa la
 * latencia, es peor: ventanas de 300 ms hacen que a tempo vivo una nota se
 * confunda con la siguiente.
 *
 * La medida es la mediana de varios golpes, no la media: si el usuario falla un
 * golpe o el detector se pierde uno, la media se va y la mediana no.
 *
 * Afinacion
 * ---------
 * Un piano acustico real casi nunca esta a 440 Hz exactos, y uno sin afinar
 * desde hace anos puede estar un cuarto de tono bajo. Si el detector insiste en
 * 440, cada nota llega con una desviacion sistematica y, en el peor caso, se
 * confunde con la vecina. Medir el La real del piano y usarlo como referencia
 * resuelve el problema de raiz.
 */

/** Resultado de la calibracion de latencia. */
export interface LatencyCalibration {
  /** Latencia estimada, en milisegundos. */
  latencyMs: number;
  /** Dispersion de las medidas (desviacion absoluta mediana), en ms. */
  jitterMs: number;
  /** Cuantos golpes se usaron. */
  sampleCount: number;
  /** False si hay demasiada dispersion para fiarse. */
  reliable: boolean;
}

/**
 * Estima la latencia a partir de golpes contra un metronomo.
 *
 * El usuario toca una nota cualquiera al pulso de un metronomo. La diferencia
 * entre cuando sono el clic y cuando el detector afirmo la nota es la latencia
 * mas el error humano; la mediana sobre varios golpes cancela el error humano,
 * que no tiene sesgo, y deja la latencia, que si lo tiene.
 *
 * @param clickTimes instantes de los clics del metronomo, en segundos.
 * @param detectionTimes instantes en los que el detector afirmo una nota.
 * @param maxPairingSec distancia maxima para emparejar un golpe con un clic.
 */
export function estimateLatency(
  clickTimes: readonly number[],
  detectionTimes: readonly number[],
  maxPairingSec = 0.4,
): LatencyCalibration {
  const deltas: number[] = [];

  for (const click of clickTimes) {
    // Se empareja cada clic con la deteccion posterior mas cercana. Posterior,
    // porque la latencia solo puede ser positiva: la app no puede enterarse
    // antes de que suene.
    let best: number | null = null;
    for (const d of detectionTimes) {
      if (d < click) continue;
      const delta = d - click;
      if (delta > maxPairingSec) break;
      if (best === null || delta < best) best = delta;
    }
    if (best !== null) deltas.push(best * 1000);
  }

  if (deltas.length === 0) {
    return { latencyMs: 0, jitterMs: 0, sampleCount: 0, reliable: false };
  }

  const latencyMs = median(deltas);
  // Desviacion absoluta mediana: robusta frente a un golpe suelto muy desviado.
  const jitterMs = median(deltas.map((d) => Math.abs(d - latencyMs)));

  return {
    latencyMs,
    jitterMs,
    sampleCount: deltas.length,
    // Se exigen al menos cuatro golpes y un jitter por debajo de la ventana
    // "perfecta" del emparejador: si el dispositivo es mas inestable que eso,
    // compensar la mediana no arregla nada y conviene decirselo al usuario.
    reliable: deltas.length >= 4 && jitterMs < 50,
  };
}

/** Resultado de la calibracion de afinacion. */
export interface TuningCalibration {
  /** Referencia medida, en Hz. */
  a4Hz: number;
  /** Desviacion respecto a 440 Hz, en cents. */
  centsFrom440: number;
  sampleCount: number;
  reliable: boolean;
}

/**
 * Estima la referencia de afinacion del piano.
 *
 * El usuario toca varias notas; el detector reporta la desviacion en cents de
 * cada una respecto al temperamento igual a 440 Hz. La mediana de esas
 * desviaciones es el desplazamiento global del instrumento.
 *
 * Se usa la mediana y no la media por un motivo propio del piano: el afinado
 * real no es temperamento igual puro sino que lleva "estiramiento" (las octavas
 * agudas se afinan algo altas y las graves algo bajas, para compensar la
 * inarmonicidad de las cuerdas). Eso hace que las desviaciones por nota formen
 * una curva, no una constante, y la mediana recoge el centro de esa curva sin
 * que los extremos del teclado la arrastren.
 */
export function estimateTuning(centsOffsets: readonly number[]): TuningCalibration {
  const usable = centsOffsets.filter((c) => Number.isFinite(c) && Math.abs(c) < 50);
  if (usable.length === 0) {
    return { a4Hz: 440, centsFrom440: 0, sampleCount: 0, reliable: false };
  }

  const centsFrom440 = median([...usable]);
  const a4Hz = 440 * Math.pow(2, centsFrom440 / 1200);
  const spread = median(usable.map((c) => Math.abs(c - centsFrom440)));

  return {
    a4Hz,
    centsFrom440,
    sampleCount: usable.length,
    reliable: usable.length >= 5 && spread < 20,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
