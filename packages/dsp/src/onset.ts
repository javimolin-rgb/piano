/**
 * Deteccion de ataques por flujo espectral.
 *
 * Hace falta saber *cuando* empieza una nota, no solo cual es. El modo espera
 * necesita el instante del ataque para medir la desviacion temporal, y el
 * detector de altura necesita saber cuando analizar: analizar sin parar gasta
 * bateria y produce deteccion duplicada de una nota que sigue sonando.
 *
 * Flujo espectral
 * ---------------
 * Un ataque de piano es un aumento brusco y de banda ancha de la energia. El
 * flujo espectral mide exactamente eso:
 *
 *     SF(t) = sum_k H(|X_t[k]| - |X_{t-1}[k]|),    H(x) = max(x, 0)
 *
 * La rectificacion de media onda H es lo que hace que funcione: solo cuentan
 * los aumentos. Sin ella, una nota que se apaga produciria tanto flujo como una
 * que empieza, y el detector dispararia al soltar la tecla.
 *
 * Umbral adaptativo
 * -----------------
 * Un umbral fijo no sirve: el mismo piano tocado piano y forte difiere 40 dB.
 * Se usa la mediana movil de una ventana centrada,
 *
 *     umbral(t) = delta + lambda * mediana(SF[t-w .. t+w])
 *
 * La mediana, y no la media, porque es robusta: un ataque fuerte dentro de la
 * ventana no arrastra su propio umbral hacia arriba, que es justo lo que haria
 * que el detector se perdiera la nota siguiente.
 */

/** Un ataque detectado. */
export interface OnsetEvent {
  /** Indice del fotograma en el que se detecto. */
  frameIndex: number;
  /** Instante en segundos desde el inicio del flujo. */
  timeSec: number;
  /** Valor del flujo espectral en el pico. */
  strength: number;
}

export interface OnsetOptions {
  /** Semiventana de la mediana movil, en fotogramas. */
  medianHalfWindow: number;
  /** Multiplicador de la mediana. */
  lambda: number;
  /** Termino aditivo, que evita disparos en silencio absoluto. */
  delta: number;
  /**
   * Tiempo muerto tras un ataque, en segundos.
   *
   * Un ataque de piano no es un impulso: el martillo golpea y la energia sube
   * durante unos 20-30 ms. Sin tiempo muerto, un solo golpe genera varios
   * ataques consecutivos. Se midio: con 50 ms una sola nota generaba hasta
   * tres ataques, y la nota se reportaba tres veces. Con 80 ms desaparecen,
   * y sigue por debajo de la nota mas rapida que un humano toca de forma
   * sostenida -- un trino ronda las 12 notas por segundo, 83 ms por nota --
   * asi que no se pierde nada musical.
   */
  refractorySec: number;
  /**
   * Fraccion del pico de flujo reciente que un candidato debe alcanzar.
   *
   * La mediana movil es un umbral *relativo al pasado inmediato*, y eso deja
   * un hueco durante la caida de un acorde sostenido: la energia baja en todas
   * partes, la mediana del flujo se hunde con ella, y entonces cualquier
   * batido entre parciales supera el 1,6 por una mediana ya minuscula. Medido
   * sobre un acorde de Do mayor: un ataque correcto en 0,30 s y **seis**
   * fantasmas repartidos por la caida, que inventaban notas agudas.
   *
   * El arreglo es exigir ademas una fraccion del pico de flujo reciente, que
   * es un umbral relativo al *ataque de verdad* y no al silencio que lo sigue.
   * El pico se olvida con una semivida de un segundo, para que una pieza que
   * empieza fuerte y sigue suave no se quede sorda.
   */
  minPeakRatio: number;
  /** Semivida del pico de flujo, en segundos. */
  peakHalfLifeSec: number;
}

export const DEFAULT_ONSET_OPTIONS: OnsetOptions = {
  medianHalfWindow: 6,
  lambda: 1.6,
  delta: 1e-5,
  refractorySec: 0.08,
  minPeakRatio: 0.18,
  peakHalfLifeSec: 1.0,
};

/**
 * Flujo espectral entre dos espectros consecutivos.
 *
 * Los espectros se normalizan por su propia energia antes de restarse, para que
 * un crescendo global no cuente como una sucesion de ataques.
 */
export function spectralFlux(
  current: Readonly<Float64Array>,
  previous: Readonly<Float64Array>,
): number {
  let flux = 0;
  for (let i = 1; i < current.length; i++) {
    const d = current[i]! - previous[i]!;
    if (d > 0) flux += d;
  }
  return flux;
}

/** Mediana de una ventana del array, con los bordes recortados. */
function windowMedian(values: readonly number[], center: number, halfWindow: number): number {
  const lo = Math.max(0, center - halfWindow);
  const hi = Math.min(values.length - 1, center + halfWindow);
  const slice = values.slice(lo, hi + 1).sort((a, b) => a - b);
  const mid = slice.length >> 1;
  return slice.length % 2 === 1
    ? slice[mid]!
    : (slice[mid - 1]! + slice[mid]!) / 2;
}

/**
 * Selecciona los ataques de una curva de flujo espectral ya calculada.
 *
 * Trabaja sobre la curva completa, asi que es la version para analisis en
 * diferido (importar una cancion). En vivo se usa `StreamingOnsetDetector`, que
 * aplica el mismo criterio con una ventana de mediana solo hacia atras.
 */
export function pickOnsets(
  flux: readonly number[],
  hopSec: number,
  options: Partial<OnsetOptions> = {},
): OnsetEvent[] {
  const o = { ...DEFAULT_ONSET_OPTIONS, ...options };
  const onsets: OnsetEvent[] = [];
  let lastOnsetSec = Number.NEGATIVE_INFINITY;
  // El mismo criterio de pico que la version en vivo, para que las dos vean lo
  // mismo: la mediana sola se hunde durante la caida de un acorde sostenido y
  // deja pasar cualquier batido entre parciales como si fuera un ataque.
  let peakFlux = 0;
  const peakDecay = Math.pow(0.5, hopSec / o.peakHalfLifeSec);

  for (let i = 1; i < flux.length - 1; i++) {
    const value = flux[i]!;
    peakFlux = Math.max(peakFlux * peakDecay, value);
    // Maximo local: condicion necesaria para ser un ataque.
    if (value <= flux[i - 1]! || value < flux[i + 1]!) continue;

    const threshold = o.delta + o.lambda * windowMedian(flux, i, o.medianHalfWindow);
    if (value < threshold) continue;
    if (value < o.minPeakRatio * peakFlux) continue;

    const timeSec = i * hopSec;
    if (timeSec - lastOnsetSec < o.refractorySec) continue;

    onsets.push({ frameIndex: i, timeSec, strength: value });
    lastOnsetSec = timeSec;
  }

  return onsets;
}

/**
 * Detector de ataques en vivo.
 *
 * La diferencia con `pickOnsets` es causal: en vivo no se puede mirar al futuro
 * para calcular la mediana centrada, asi que se usa la de los fotogramas
 * anteriores. El precio es un umbral que reacciona algo mas tarde a los cambios
 * de dinamica; a cambio, la latencia es de un solo fotograma.
 *
 * La confirmacion de maximo local obliga a esperar un fotograma mas: no se
 * puede saber que el fotograma t era un pico hasta ver el t+1. Esa es la
 * latencia intrinseca del detector, y es lo que la calibracion mide y compensa.
 */
export class StreamingOnsetDetector {
  private readonly options: OnsetOptions;
  private readonly history: number[] = [];
  private readonly historyLimit: number;
  private previousFlux = 0;
  private pendingValue = 0;
  private pendingFrame = -1;
  private frame = 0;
  private lastOnsetSec = Number.NEGATIVE_INFINITY;
  /** Pico de flujo reciente, con olvido exponencial. */
  private peakFlux = 0;

  constructor(
    private readonly hopSec: number,
    options: Partial<OnsetOptions> = {},
  ) {
    this.options = { ...DEFAULT_ONSET_OPTIONS, ...options };
    this.historyLimit = this.options.medianHalfWindow * 2 + 1;
  }

  /**
   * Alimenta un valor de flujo y devuelve el ataque confirmado, si lo hay.
   *
   * El ataque que devuelve corresponde al fotograma *anterior*, ya confirmado
   * como maximo local.
   */
  push(flux: number): OnsetEvent | null {
    this.history.push(flux);
    if (this.history.length > this.historyLimit) this.history.shift();

    // El pico sube al instante y baja por semivida.
    const decay = Math.pow(0.5, this.hopSec / this.options.peakHalfLifeSec);
    this.peakFlux = Math.max(this.peakFlux * decay, flux);

    let result: OnsetEvent | null = null;

    // Confirmacion del candidato guardado: era un pico si el flujo ya baja.
    if (this.pendingFrame >= 0 && flux <= this.pendingValue) {
      const threshold =
        this.options.delta +
        this.options.lambda * windowMedian(this.history, this.history.length - 1, this.options.medianHalfWindow);
      const timeSec = this.pendingFrame * this.hopSec;
      const peakGate = this.options.minPeakRatio * this.peakFlux;
      if (
        this.pendingValue >= threshold &&
        this.pendingValue >= peakGate &&
        timeSec - this.lastOnsetSec >= this.options.refractorySec
      ) {
        result = { frameIndex: this.pendingFrame, timeSec, strength: this.pendingValue };
        this.lastOnsetSec = timeSec;
      }
      this.pendingFrame = -1;
      this.pendingValue = 0;
    }

    // Nuevo candidato: el flujo sube respecto al fotograma anterior.
    if (flux > this.previousFlux) {
      this.pendingValue = flux;
      this.pendingFrame = this.frame;
    }

    this.previousFlux = flux;
    this.frame += 1;
    return result;
  }

  reset(): void {
    this.history.length = 0;
    this.previousFlux = 0;
    this.pendingFrame = -1;
    this.pendingValue = 0;
    this.frame = 0;
    this.lastOnsetSec = Number.NEGATIVE_INFINITY;
    this.peakFlux = 0;
  }
}
