/**
 * Sonido de la app: la mano que acompana, el metronomo y la nota de respuesta.
 *
 * Tres cosas suenan durante una sesion:
 *
 *   1. la mano que el alumno *no* esta practicando, que toca la app;
 *   2. el metronomo de la cuenta atras;
 *   3. la nota que el alumno pulsa en el teclado de pantalla.
 *
 * Todo se sintetiza, sin muestras: el mismo modelo aditivo con inarmonicidad que
 * usa `@anything-piano/dsp` para probar el detector. Un piano de muestras suena
 * mejor, pero son decenas de megabytes y aqui lo que importa es que la altura
 * sea exacta y que no haya nada que descargar.
 *
 * El reloj es el de WebAudio
 * --------------------------
 * Todo se programa contra `AudioContext.currentTime`, nunca con `setTimeout`. El
 * reloj de JavaScript se retrasa cuando el hilo principal esta ocupado -- y aqui
 * el hilo principal esta dibujando un piano roll a 60 fps -- mientras que el de
 * audio corre en su propio hilo. Con `setTimeout` el acompanamiento se arrastra
 * justo cuando mas notas hay en pantalla, que es cuando mas se nota.
 */

export interface VoiceOptions {
  /** Parciales sintetizados. Mas de ocho no se distinguen y cuestan CPU. */
  partials: number;
  /** Coeficiente de inarmonicidad de la cuerda. */
  inharmonicity: number;
  /** Constante de decaimiento del fundamental, en segundos. */
  decaySec: number;
}

export const DEFAULT_VOICE: VoiceOptions = {
  partials: 8,
  inharmonicity: 2e-4,
  decaySec: 1.8,
};

export class AudioEngine {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly voice: VoiceOptions;

  constructor(voice: Partial<VoiceOptions> = {}) {
    this.voice = { ...DEFAULT_VOICE, ...voice };
  }

  /**
   * Arranca el contexto de audio.
   *
   * Tiene que llamarse desde un gesto del usuario: los navegadores no dejan
   * sonar nada hasta que alguien ha tocado la pantalla.
   */
  async resume(): Promise<void> {
    if (!this.context) {
      this.context = new AudioContext({ latencyHint: "interactive" });
      this.master = this.context.createGain();
      this.master.gain.value = 0.7;
      this.master.connect(this.context.destination);
    }
    if (this.context.state === "suspended") await this.context.resume();
  }

  get currentTime(): number {
    return this.context?.currentTime ?? 0;
  }

  get ready(): boolean {
    return this.context !== null && this.context.state === "running";
  }

  /** Latencia de salida declarada por el navegador, en milisegundos. */
  get outputLatencyMs(): number {
    if (!this.context) return 0;
    const latency = this.context.outputLatency || this.context.baseLatency || 0;
    return latency * 1000;
  }

  /**
   * Corta todo lo que estuviera sonando o programado.
   *
   * Se cambia el nodo de salida en vez de apagar el volumen: las notas ya
   * programadas cuelgan del anterior, asi que al soltarlo dejan de oirse de
   * golpe. Apagar el volumen las dejaria sonando en silencio y volverian a
   * aparecer al subirlo.
   */
  detenerTodo(): void {
    if (!this.context || !this.master) return;
    const volumen = this.master.gain.value;
    this.master.disconnect();
    this.master = this.context.createGain();
    this.master.gain.value = volumen;
    this.master.connect(this.context.destination);
  }

  setVolume(value: number): void {
    if (this.master) this.master.gain.value = Math.max(0, Math.min(1, value));
  }

  /**
   * Programa una nota de piano.
   *
   * @param when momento en el reloj de audio; 0 o menos significa "ya".
   */
  playNote(midi: number, when = 0, durationSec = 1.2, velocity = 96): void {
    const ctx = this.context;
    const master = this.master;
    if (!ctx || !master) return;

    const start = when > 0 ? when : ctx.currentTime + 0.005;
    const f0 = 440 * Math.pow(2, (midi - 69) / 12);
    const amplitude = Math.max(0.05, Math.min(1, velocity / 127)) * 0.18;
    const { partials, inharmonicity, decaySec } = this.voice;

    for (let k = 1; k <= partials; k += 1) {
      const frequency = k * f0 * Math.sqrt(1 + inharmonicity * k * k);
      if (frequency >= ctx.sampleRate / 2) break;

      const oscillator = ctx.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;

      const gain = ctx.createGain();
      // Los parciales altos se apagan antes que el fundamental, que es lo que
      // da el timbre de cuerda percutida: sin eso suena a organo.
      const tau = decaySec / Math.sqrt(k);
      const peak = (amplitude / Math.pow(k, 1.2)) * (f0 < 65 && k === 1 ? 0.25 : 1);
      const ring = Math.min(durationSec + 0.6, tau * 3);

      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(peak, start + 0.004);
      gain.gain.exponentialRampToValueAtTime(Math.max(1e-4, peak * 0.001), start + ring);

      oscillator.connect(gain).connect(master);
      oscillator.start(start);
      oscillator.stop(start + ring + 0.02);
    }
  }

  /** Clic del metronomo. Agudo en el primer pulso del compas. */
  playClick(when = 0, accent = false): void {
    const ctx = this.context;
    const master = this.master;
    if (!ctx || !master) return;

    const start = when > 0 ? when : ctx.currentTime + 0.005;
    const oscillator = ctx.createOscillator();
    oscillator.type = "square";
    oscillator.frequency.value = accent ? 1760 : 880;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(accent ? 0.16 : 0.1, start + 0.002);
    gain.gain.exponentialRampToValueAtTime(1e-4, start + 0.07);

    oscillator.connect(gain).connect(master);
    oscillator.start(start);
    oscillator.stop(start + 0.09);
  }

  async close(): Promise<void> {
    await this.context?.close();
    this.context = null;
    this.master = null;
  }
}
