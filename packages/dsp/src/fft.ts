/**
 * FFT radix-2 en sitio, con tablas precalculadas.
 *
 * Se implementa aqui en vez de depender de una libreria por dos razones: el
 * detector corre dentro de un AudioWorklet, donde no hay acceso al grafo de
 * modulos habitual y cada asignacion de memoria en el hilo de audio es un
 * riesgo de corte; y porque reutilizar las tablas de giro entre fotogramas
 * evita recalcular senos y cosenos 86 veces por segundo.
 *
 * La transformada es
 *
 *     X[k] = sum_{n=0}^{N-1} x[n] * e^{-2*pi*i*k*n/N}
 *
 * y el algoritmo de Cooley-Tukey la calcula en O(N log N) reordenando la
 * entrada por inversion de bits y combinando mariposas de tamano creciente.
 */

export class FFT {
  readonly size: number;
  private readonly cosTable: Float64Array;
  private readonly sinTable: Float64Array;
  private readonly reverseTable: Uint32Array;

  /** @param size potencia de dos. */
  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) {
      throw new Error(`El tamano de la FFT debe ser potencia de dos, recibido ${size}`);
    }
    this.size = size;

    const half = size >> 1;
    this.cosTable = new Float64Array(half);
    this.sinTable = new Float64Array(half);
    for (let i = 0; i < half; i++) {
      this.cosTable[i] = Math.cos((-2 * Math.PI * i) / size);
      this.sinTable[i] = Math.sin((-2 * Math.PI * i) / size);
    }

    // Permutacion por inversion de bits.
    this.reverseTable = new Uint32Array(size);
    const bits = Math.log2(size);
    for (let i = 0; i < size; i++) {
      let rev = 0;
      for (let b = 0; b < bits; b++) rev |= ((i >> b) & 1) << (bits - 1 - b);
      this.reverseTable[i] = rev;
    }
  }

  /**
   * Transforma en sitio. `real` e `imag` deben medir `size`.
   */
  transform(real: Float64Array, imag: Float64Array): void {
    const n = this.size;

    // Reordenado.
    for (let i = 0; i < n; i++) {
      const j = this.reverseTable[i]!;
      if (j > i) {
        let t = real[i]!;
        real[i] = real[j]!;
        real[j] = t;
        t = imag[i]!;
        imag[i] = imag[j]!;
        imag[j] = t;
      }
    }

    // Mariposas.
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const cos = this.cosTable[k]!;
          const sin = this.sinTable[k]!;
          const a = i + j;
          const b = a + half;
          const tre = real[b]! * cos - imag[b]! * sin;
          const tim = real[b]! * sin + imag[b]! * cos;
          real[b] = real[a]! - tre;
          imag[b] = imag[a]! - tim;
          real[a] = real[a]! + tre;
          imag[a] = imag[a]! + tim;
        }
      }
    }
  }

  /**
   * Espectro de magnitud de una senal real.
   *
   * Devuelve los `size/2 + 1` bins no redundantes: para entrada real el
   * espectro es simetrico y la mitad superior no aporta informacion.
   */
  magnitudeSpectrum(signal: Float32Array | Float64Array, out?: Float64Array): Float64Array {
    const n = this.size;
    const real = new Float64Array(n);
    const imag = new Float64Array(n);
    const len = Math.min(n, signal.length);
    for (let i = 0; i < len; i++) real[i] = signal[i]!;

    this.transform(real, imag);

    const bins = (n >> 1) + 1;
    const mag = out && out.length >= bins ? out : new Float64Array(bins);
    for (let i = 0; i < bins; i++) {
      mag[i] = Math.hypot(real[i]!, imag[i]!);
    }
    return mag;
  }
}

/**
 * Ventana de Hann.
 *
 * Suaviza los extremos del fragmento para que la FFT no vea un salto brusco y
 * reparta energia por todo el espectro (fuga espectral). Su lobulo principal
 * mide 4 bins y sus lobulos laterales caen 31 dB, un compromiso adecuado
 * cuando hay que distinguir parciales vecinos de un piano.
 */
export function hannWindow(size: number): Float64Array {
  const w = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
  }
  return w;
}

/**
 * Interpolacion parabolica del pico espectral.
 *
 * Un bin de la FFT cubre sr/N Hz. A 44100 Hz con N = 4096 eso son 10.8 Hz, que
 * en la octava central ya es mas de un semitono: insuficiente. Ajustando una
 * parabola a los tres bins alrededor del maximo se recupera la posicion real
 * del pico con precision muy por debajo del bin.
 *
 * Para magnitudes y[-1], y[0], y[+1] con y[0] maximo, el vertice esta en
 *
 *     delta = 0.5 * (y[-1] - y[+1]) / (y[-1] - 2*y[0] + y[+1])
 *
 * que cae en [-0.5, 0.5].
 *
 * @returns el desplazamiento en bins respecto al indice del maximo.
 */
export function parabolicOffset(yPrev: number, yPeak: number, yNext: number): number {
  const denom = yPrev - 2 * yPeak + yNext;
  if (Math.abs(denom) < 1e-20) return 0;
  const delta = (0.5 * (yPrev - yNext)) / denom;
  return Math.max(-0.5, Math.min(0.5, delta));
}
