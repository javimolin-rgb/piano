/**
 * Transformada de Q constante, para identificar notas en vivo.
 *
 * Por que no basta una FFT
 * ------------------------
 * Una FFT reparte sus bins linealmente en frecuencia. La musica es
 * logaritmica: entre Do1 y Do#1 hay 2 Hz, y entre Do7 y Do#7 hay 125. Peor aun
 * que la rejilla es el *lobulo* de la ventana: con una Hann de 4096 muestras a
 * 44,1 kHz el lobulo principal mide +-21,5 Hz, mientras que un semitono en Do4
 * mide 15,6 Hz. Una sola nota mancha a sus dos vecinas mas que el semitono que
 * las separa, asi que un detector construido sobre esa FFT **no puede** separar
 * semitonos contiguos: no es un defecto del algoritmo, es que la informacion ya
 * no esta ahi.
 *
 * Y no se arregla alargando la ventana a secas. Se midio:
 *
 *     N=4096   10,77 Hz/bin   13/88 teclas sueltas   19/87 pares contiguos
 *     N=8192    5,38 Hz/bin    9/88                  19/87
 *     N=16384   2,69 Hz/bin    5/88                  11/87
 *     N=32768   1,35 Hz/bin    1/88                   1/87
 *
 * Empeora, porque una ventana fija larga da una resolucion temporal pesima en
 * el agudo (donde sobra resolucion frecuencial) a la vez que sigue sin dar la
 * suficiente en el grave.
 *
 * Que hace la CQT
 * ---------------
 * Reparte los bins geometricamente y le da a cada uno **su propia ventana**:
 *
 *     Q = 1 / (2^(1/B) - 1)          B = bins por octava
 *     longitud_k = Q * SR / f_k
 *
 * Asi cada bin cubre siempre la misma fraccion de semitono en todo el teclado.
 * Con B = 36 (tres bins por semitono) dos semitonos contiguos quedan separados
 * por tres bins **por construccion**, y de paso el agudo responde rapido
 * -- su ventana es corta -- mientras el grave usa la ventana larga que necesita.
 *
 * El tope de ventana, y la zona ciega
 * -----------------------------------
 * El bin mas grave pediria Q*SR/27,5 Hz. A 22050 Hz son 41.000 muestras. Se
 * limita a `maxWindow` = 16384, y hay que decir la consecuencia: los bins por
 * debajo de `lowestResolvableHz` (69 Hz, Do#2) quedan **a cero por
 * construccion**, no por silencio. Esas 16 teclas se recuperan por sus
 * armonicos, que si caben.
 *
 * Es exactamente el mismo tope, el mismo piso y el mismo compromiso que el
 * servicio de transcripcion, y a proposito: es un algoritmo medido, no dos.
 *
 * Coste
 * -----
 * El nucleo se construye una vez. Calcularlo con una FFT por bin seria tirar
 * trabajo: un atomo agudo dura 271 muestras y se estaria transformando sobre
 * 16384. En su lugar se calcula la DFT **solo en los bins donde el atomo tiene
 * energia**, que son +-8*N/L alrededor de su frecuencia. El coste por bin sale
 * independiente de L -- L muestras por 16N/L bins = 16N operaciones -- asi que
 * el nucleo entero cuesta lo mismo que unas pocas FFT en vez de 264.
 */

import { PIANO_HIGHEST_MIDI, PIANO_LOWEST_MIDI, midiToFreq } from "@anything-piano/core";

import { FFT } from "./fft.js";

/** Donde se coloca el atomo dentro del fotograma. */
export type AtomAlignment = "center" | "right";

export interface CqtOptions {
  sampleRate: number;
  /** Bins por octava. 36 = tres por semitono. */
  binsPerOctave: number;
  lowestMidi: number;
  highestMidi: number;
  /**
   * Coeficientes del nucleo por debajo de esta fraccion del maximo *del propio
   * bin* se anulan. El criterio es relativo y no absoluto porque la amplitud de
   * los atomos varia varios ordenes de magnitud entre el bin mas grave y el mas
   * agudo; con un umbral absoluto los agudos se quedarian sin nucleo.
   */
  sparsityThreshold: number;
  /** Tope de la ventana, en muestras. Define el piso de resolucion. */
  maxWindow: number;
  /**
   * `center` reproduce el servicio de transcripcion: el atomo mira al centro
   * del fotograma. `right` lo alinea con la muestra mas reciente, que es lo que
   * interesa en vivo: una nota aguda, cuyo atomo es corto, se identifica en
   * cuanto han entrado sus pocas muestras, sin esperar a llenar el fotograma.
   */
  alignment: AtomAlignment;
  a4: number;
}

export const DEFAULT_CQT_OPTIONS: CqtOptions = {
  sampleRate: 22050,
  binsPerOctave: 36,
  lowestMidi: PIANO_LOWEST_MIDI,
  highestMidi: PIANO_HIGHEST_MIDI,
  sparsityThreshold: 0.0054,
  maxWindow: 1 << 14,
  alignment: "center",
  a4: 440,
};

/** Nucleo de un bin: los coeficientes no nulos y donde empiezan. */
interface BinKernel {
  /** Indice del primer bin de FFT con coeficiente no nulo. */
  offset: number;
  /** Parte real de los coeficientes, ya conjugados. */
  re: Float64Array;
  /** Parte imaginaria de los coeficientes, ya conjugados. */
  im: Float64Array;
}

export class ConstantQTransform {
  readonly options: CqtOptions;
  readonly binCount: number;
  readonly fftSize: number;
  readonly q: number;
  readonly frequencies: Float64Array;
  /**
   * Frecuencia mas grave que la ventana permite resolver. Por debajo, los bins
   * valen cero por construccion y la altura se recupera por armonicos.
   */
  readonly lowestResolvableHz: number;

  private readonly kernels: BinKernel[];
  private readonly fft: FFT;
  private readonly re: Float64Array;
  private readonly im: Float64Array;

  constructor(options: Partial<CqtOptions> = {}) {
    const o = { ...DEFAULT_CQT_OPTIONS, ...options };
    this.options = o;

    const semitones = o.highestMidi - o.lowestMidi;
    this.binCount = Math.floor((semitones * o.binsPerOctave) / 12) + 1;
    this.q = 1 / (Math.pow(2, 1 / o.binsPerOctave) - 1);

    this.frequencies = new Float64Array(this.binCount);
    for (let k = 0; k < this.binCount; k++) {
      this.frequencies[k] = midiToFreq(o.lowestMidi + (k * 12) / o.binsPerOctave, o.a4);
    }

    // La ventana mas larga la pide el bin mas grave, con el tope aplicado.
    const longest = Math.ceil((this.q * o.sampleRate) / this.frequencies[0]!);
    this.fftSize = 1 << Math.ceil(Math.log2(Math.min(longest, o.maxWindow)));
    this.lowestResolvableHz = (this.q * o.sampleRate) / this.fftSize;

    this.fft = new FFT(this.fftSize);
    this.re = new Float64Array(this.fftSize);
    this.im = new Float64Array(this.fftSize);
    this.kernels = this.buildKernels();
  }

  /** Fraccion de coeficientes no nulos, para comprobar que el nucleo es disperso. */
  get sparsity(): number {
    const total = this.binCount * (this.fftSize / 2 + 1);
    let nnz = 0;
    for (const k of this.kernels) nnz += k.re.length;
    return total > 0 ? nnz / total : 0;
  }

  private buildKernels(): BinKernel[] {
    const { sampleRate, sparsityThreshold, alignment } = this.options;
    const n = this.fftSize;
    const half = n / 2;
    const out: BinKernel[] = [];

    for (let k = 0; k < this.binCount; k++) {
      const freq = this.frequencies[k]!;
      const length = Math.ceil((this.q * sampleRate) / freq);
      if (length > n) {
        // Bin demasiado grave para esta ventana: queda vacio a proposito.
        out.push({ offset: 0, re: new Float64Array(0), im: new Float64Array(0) });
        continue;
      }

      const start = alignment === "center" ? (n - length) >> 1 : n - length;

      // El atomo tiene energia solo alrededor de su propia frecuencia: un ancho
      // de 8 lobulos de la ventana de longitud L, que en bins de la FFT de
      // tamano n son 8*n/L. Calcular la DFT solo ahi cuesta L * 16n/L = 16n
      // operaciones, independiente de L.
      const centerBin = (freq * n) / sampleRate;
      const halfWidth = Math.max(8, Math.ceil((8 * n) / length));
      const lo = Math.max(0, Math.floor(centerBin - halfWidth));
      const hi = Math.min(half, Math.ceil(centerBin + halfWidth));
      const width = hi - lo + 1;
      if (width <= 0) {
        out.push({ offset: 0, re: new Float64Array(0), im: new Float64Array(0) });
        continue;
      }

      const re = new Float64Array(width);
      const im = new Float64Array(width);
      let peak = 0;

      // La ventana se calcula una vez por bin, no una vez por coeficiente.
      const hann = new Float64Array(length);
      for (let t = 0; t < length; t++) {
        hann[t] = (0.5 * (1 - Math.cos((2 * Math.PI * t) / (length - 1)))) / length;
      }

      for (let b = lo; b <= hi; b++) {
        // X[b] = sum_t  (hann[t]/L) * exp(2i*pi*f*t/SR) * exp(-2i*pi*b*(t+start)/n)
        //
        // El giro por muestra es constante, asi que en vez de llamar a cos y
        // sin una vez por muestra -- que es lo que hacia que construir el
        // nucleo costara dos segundos, inaceptable al abrir la app en una
        // tableta -- se avanza la fase multiplicando por un paso fijo.
        let sr = 0;
        let si = 0;
        const dPhase = 2 * Math.PI * (freq / sampleRate - b / n);
        const stepRe = Math.cos(dPhase);
        const stepIm = Math.sin(dPhase);
        let curRe = 1;
        let curIm = 0;
        for (let t = 0; t < length; t++) {
          const w = hann[t]!;
          sr += w * curRe;
          si += w * curIm;
          const nextRe = curRe * stepRe - curIm * stepIm;
          curIm = curRe * stepIm + curIm * stepRe;
          curRe = nextRe;
        }
        // Desplazamiento del atomo dentro del fotograma: fase lineal.
        const shift = (-2 * Math.PI * b * start) / n;
        const cs = Math.cos(shift);
        const sn = Math.sin(shift);
        const xr = sr * cs - si * sn;
        const xi = sr * sn + si * cs;

        // Se guarda ya conjugado: el producto con el espectro de la senal es
        // una correlacion, no una convolucion.
        const i = b - lo;
        re[i] = xr;
        im[i] = -xi;
        const mag = Math.hypot(xr, xi);
        if (mag > peak) peak = mag;
      }

      if (peak > 0) {
        const floor = sparsityThreshold * peak;
        for (let i = 0; i < width; i++) {
          if (Math.hypot(re[i]!, im[i]!) < floor) {
            re[i] = 0;
            im[i] = 0;
          }
        }
      }

      out.push({ offset: lo, re, im });
    }

    return out;
  }

  /**
   * Magnitud de la CQT de un fotograma.
   *
   * @param frame exactamente `fftSize` muestras.
   * @param out buffer de salida opcional, de `binCount` elementos.
   */
  transformFrame(frame: Readonly<Float32Array | Float64Array>, out?: Float64Array): Float64Array {
    const n = this.fftSize;
    if (frame.length !== n) {
      throw new Error(`El fotograma debe tener ${n} muestras, recibido ${frame.length}`);
    }

    this.re.set(frame);
    this.im.fill(0);
    this.fft.transform(this.re, this.im);

    const result = out ?? new Float64Array(this.binCount);
    for (let k = 0; k < this.binCount; k++) {
      const kern = this.kernels[k]!;
      let accRe = 0;
      let accIm = 0;
      for (let i = 0; i < kern.re.length; i++) {
        const b = kern.offset + i;
        const sr = this.re[b]!;
        const si = this.im[b]!;
        const kr = kern.re[i]!;
        const ki = kern.im[i]!;
        accRe += sr * kr - si * ki;
        accIm += sr * ki + si * kr;
      }
      result[k] = Math.hypot(accRe, accIm);
    }
    return result;
  }

  /**
   * Colapsa los bins a una energia por tecla, tomando el **maximo** de los
   * sub-bins de cada semitono.
   *
   * El maximo y no la media: si el piano esta veinte cents bajo, la energia cae
   * en el sub-bin lateral, y promediar la diluiria con dos sub-bins vacios. Es
   * justo la tolerancia a la desafinacion para la que estan los tres bins.
   */
  collapseToKeys(bins: Readonly<Float64Array>, out?: Float64Array): Float64Array {
    const per = this.options.binsPerOctave / 12;
    const keys = this.options.highestMidi - this.options.lowestMidi + 1;
    const result = out ?? new Float64Array(keys);
    const span = Math.floor(per);
    const firstOffset = Math.floor(span / 2);

    for (let key = 0; key < keys; key++) {
      const center = Math.round(key * per);
      let max = 0;
      for (let d = -firstOffset; d <= span - 1 - firstOffset; d++) {
        const idx = center + d;
        if (idx < 0 || idx >= bins.length) continue;
        const v = bins[idx]!;
        if (v > max) max = v;
      }
      result[key] = max;
    }
    return result;
  }

  /**
   * Desviacion de una tecla respecto al temperamento igual, en cents.
   *
   * Con tres sub-bins por semitono la rejilla da saltos de 33 cents, que no
   * basta para calibrar un piano: hay que interpolar. Se ajusta una parabola a
   * los tres sub-bins, que es lo correcto porque en escala logaritmica de
   * frecuencia el pico de un bin de la CQT es simetrico, y el vertice de esa
   * parabola cae donde esta la altura real.
   *
   * Sirve para la pantalla de calibracion: un piano acustico rara vez esta a
   * 440 exactos, y ademas se afina estirado, con los agudos un poco altos y los
   * graves un poco bajos a proposito.
   */
  centsOffset(bins: Readonly<Float64Array>, key: number): number {
    const per = this.options.binsPerOctave / 12;
    const center = Math.round(key * per);
    const left = center - 1;
    const right = center + 1;
    if (left < 0 || right >= bins.length) return 0;

    const a = bins[left]!;
    const b = bins[center]!;
    const c = bins[right]!;
    // Solo tiene sentido interpolar si el centro es el maximo de los tres.
    if (b <= 0 || b < a || b < c) return 0;
    const denom = a - 2 * b + c;
    if (Math.abs(denom) < 1e-20) return 0;
    const delta = (0.5 * (a - c)) / denom;
    if (!Number.isFinite(delta) || Math.abs(delta) > 1) return 0;
    // Cada sub-bin son 100/per cents.
    return (delta * 100) / per;
  }

  /** Indice de la tecla mas grave cuyo bin la ventana puede resolver. */
  get floorKey(): number {
    const { lowestMidi, a4 } = this.options;
    for (let key = 0; key + lowestMidi <= this.options.highestMidi; key++) {
      if (midiToFreq(key + lowestMidi, a4) >= this.lowestResolvableHz) return key;
    }
    return this.options.highestMidi - lowestMidi + 1;
  }
}
