/**
 * Sintesis aditiva de notas de piano.
 *
 * Cumple dos funciones: es la fuente de sonido con la que la app toca la mano
 * que el usuario no esta practicando y la cuenta atras, y es el banco de
 * pruebas del detector. Lo segundo importa tanto como lo primero: probar un
 * detector de alturas con sinusoides puras no demuestra nada, porque el
 * problema real son los armonicos y es justo lo que una sinusoide no tiene.
 *
 * Modelo
 * ------
 * Cada nota es una suma de parciales
 *
 *     x(t) = sum_k a_k * exp(-t/tau_k) * sin(2*pi*f_k*t + phi_k)
 *
 * con tres rasgos tomados del instrumento real:
 *
 *   - Inarmonicidad: f_k = k*f0*sqrt(1 + B*k^2). La rigidez de la cuerda sube
 *     los parciales altos; sin esto, el banco de pruebas seria mas facil que la
 *     realidad y ocultaria errores del detector.
 *   - Decaimiento dependiente de la frecuencia: tau_k decrece con k. En un
 *     piano el brillo se apaga antes que el cuerpo, por eso una nota suena
 *     brillante al atacar y oscura al mantenerse.
 *   - Amplitudes decrecientes: a_k ~ 1/k^1.2, con el fundamental debil en el
 *     extremo grave, como en un piano real, donde el tono de las notas mas
 *     graves lo lleva la serie armonica y no el fundamental.
 */

import { midiToFreq } from "@anything-piano/core";

export interface SynthOptions {
  sampleRate: number;
  /** Numero de parciales. */
  partials: number;
  /** Coeficiente de inarmonicidad. */
  inharmonicity: number;
  /** Constante de decaimiento del fundamental, en segundos. */
  decaySec: number;
  /** Tiempo de ataque, en segundos. */
  attackSec: number;
  /** Amplitud de pico en [0,1]. */
  amplitude: number;
}

export const DEFAULT_SYNTH_OPTIONS: SynthOptions = {
  sampleRate: 44100,
  partials: 12,
  inharmonicity: 2e-4,
  decaySec: 1.8,
  attackSec: 0.004,
  amplitude: 0.25,
};

/**
 * Sintetiza una nota.
 *
 * @param midi altura MIDI.
 * @param durationSec duracion del fragmento generado.
 * @returns muestras mono.
 */
export function synthesizeNote(
  midi: number,
  durationSec: number,
  options: Partial<SynthOptions> = {},
  a4 = 440,
): Float32Array {
  const o = { ...DEFAULT_SYNTH_OPTIONS, ...options };
  const n = Math.max(1, Math.round(durationSec * o.sampleRate));
  const out = new Float32Array(n);
  const f0 = midiToFreq(midi, a4);
  const nyquist = o.sampleRate / 2;

  // El fundamental de las notas muy graves es debil en un piano real: la caja
  // no radia bien por debajo de unos 60 Hz.
  const weakFundamental = f0 < 65;

  for (let k = 1; k <= o.partials; k++) {
    const fk = k * f0 * Math.sqrt(1 + o.inharmonicity * k * k);
    if (fk >= nyquist) break;

    let amp = 1 / Math.pow(k, 1.2);
    if (weakFundamental && k === 1) amp *= 0.25;
    // Los parciales altos se apagan antes: el brillo decae mas rapido que el
    // cuerpo del sonido.
    const tau = o.decaySec / Math.pow(k, 0.5);
    // Fase inicial fija por parcial pero distinta entre ellos: con todas las
    // fases a cero el ataque suma un pico irreal que satura.
    const phase = (k * 2.399963) % (2 * Math.PI);
    const omega = (2 * Math.PI * fk) / o.sampleRate;

    for (let i = 0; i < n; i++) {
      const t = i / o.sampleRate;
      const envelope = Math.exp(-t / tau);
      out[i]! += amp * envelope * Math.sin(omega * i + phase);
    }
  }

  // Ataque: una rampa corta evita el chasquido de empezar en mitad de un ciclo.
  const attackSamples = Math.max(1, Math.round(o.attackSec * o.sampleRate));
  let peak = 0;
  for (let i = 0; i < n; i++) {
    if (i < attackSamples) out[i]! *= i / attackSamples;
    const a = Math.abs(out[i]!);
    if (a > peak) peak = a;
  }

  if (peak > 0) {
    const gain = o.amplitude / peak;
    for (let i = 0; i < n; i++) out[i]! *= gain;
  }

  return out;
}

/** Una nota dentro de una mezcla: altura y momento de ataque. */
export interface SynthEvent {
  midi: number;
  atSec: number;
  /** Duracion audible; por defecto, hasta el final del buffer. */
  durationSec?: number;
  /** Ganancia relativa, para simular dinamicas distintas. */
  gain?: number;
}

/**
 * Mezcla varias notas en un solo buffer.
 *
 * Es el generador de casos de prueba del detector: permite construir acordes,
 * escalas y texturas con tiempos exactos y comprobar que lo detectado coincide.
 */
export function synthesizeMix(
  events: readonly SynthEvent[],
  totalSec: number,
  options: Partial<SynthOptions> = {},
  a4 = 440,
): Float32Array {
  const o = { ...DEFAULT_SYNTH_OPTIONS, ...options };
  const n = Math.max(1, Math.round(totalSec * o.sampleRate));
  const out = new Float32Array(n);

  for (const ev of events) {
    const start = Math.round(ev.atSec * o.sampleRate);
    if (start >= n) continue;
    const dur = ev.durationSec ?? totalSec - ev.atSec;
    const note = synthesizeNote(ev.midi, dur, o, a4);
    const gain = ev.gain ?? 1;
    const len = Math.min(note.length, n - start);
    for (let i = 0; i < len; i++) {
      out[start + i]! += note[i]! * gain;
    }
  }

  // Normaliza solo si la suma se pasa, para no alterar las dinamicas relativas.
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]!));
  if (peak > 0.99) {
    const gain = 0.99 / peak;
    for (let i = 0; i < n; i++) out[i]! *= gain;
  }

  return out;
}

/** Ruido blanco, para probar el suelo de ruido del detector. */
export function whiteNoise(samples: number, amplitude: number, seed = 1): Float32Array {
  const out = new Float32Array(samples);
  // Generador congruencial: determinista, para que los tests sean reproducibles.
  let state = seed >>> 0;
  for (let i = 0; i < samples; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    out[i] = ((state / 0xffffffff) * 2 - 1) * amplitude;
  }
  return out;
}
