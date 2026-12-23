/**
 * Conversiones altura <-> frecuencia y nombres de nota.
 *
 * Toda la precision de la deteccion arranca aqui. El temperamento igual define
 *
 *     f(m) = A4 * 2^((m - 69) / 12)
 *
 * con m el numero MIDI y A4 la referencia (440 Hz por defecto). La inversa es
 *
 *     m(f) = 69 + 12 * log2(f / A4)
 *
 * Un semitono son 100 cents, asi que el error en cents de una frecuencia
 * medida respecto a la nota mas cercana es
 *
 *     cents = 1200 * log2(f / f(m_cercana))
 *
 * y la banda de decision entre dos semitonos esta en +-50 cents. Por eso el
 * detector trabaja en cents y no en Hz: a 55 Hz (A1) un semitono son 3.3 Hz,
 * pero a 3520 Hz (A7) son 209 Hz. En cents la tolerancia es constante.
 */

import { PIANO_HIGHEST_MIDI, PIANO_LOWEST_MIDI, type Midi } from "./types.js";

/** Referencia de afinacion por defecto, en Hz. */
export const DEFAULT_A4 = 440;

/** Numero MIDI de A4. */
export const A4_MIDI = 69;

/** Frecuencia de una nota MIDI (acepta valores fraccionarios). */
export function midiToFreq(midi: number, a4 = DEFAULT_A4): number {
  return a4 * Math.pow(2, (midi - A4_MIDI) / 12);
}

/** Nota MIDI fraccionaria correspondiente a una frecuencia. */
export function freqToMidiFloat(freq: number, a4 = DEFAULT_A4): number {
  if (freq <= 0) return Number.NaN;
  return A4_MIDI + 12 * Math.log2(freq / a4);
}

/** Nota MIDI entera mas cercana a una frecuencia. */
export function freqToMidi(freq: number, a4 = DEFAULT_A4): Midi {
  return Math.round(freqToMidiFloat(freq, a4));
}

/**
 * Desviacion en cents de `freq` respecto a la nota temperada mas cercana.
 * Siempre cae en (-50, +50].
 */
export function centsFromNearestNote(freq: number, a4 = DEFAULT_A4): number {
  const exact = freqToMidiFloat(freq, a4);
  return (exact - Math.round(exact)) * 100;
}

/** Diferencia en cents entre dos frecuencias. */
export function centsBetween(freqA: number, freqB: number): number {
  return 1200 * Math.log2(freqA / freqB);
}

/** True si la nota cae dentro de las 88 teclas. */
export function isOnPiano(midi: number): boolean {
  return (
    Number.isInteger(midi) &&
    midi >= PIANO_LOWEST_MIDI &&
    midi <= PIANO_HIGHEST_MIDI
  );
}

/** Recorta una nota al rango del piano. */
export function clampToPiano(midi: number): Midi {
  return Math.min(PIANO_HIGHEST_MIDI, Math.max(PIANO_LOWEST_MIDI, Math.round(midi)));
}

const BLACK_KEY_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);

/** True si la tecla es negra (Do#, Re#, Fa#, Sol#, La#). */
export function isBlackKey(midi: Midi): boolean {
  return BLACK_KEY_PITCH_CLASSES.has(((midi % 12) + 12) % 12);
}

/** Clase de altura 0..11, con 0 = Do. */
export function pitchClass(midi: Midi): number {
  return ((midi % 12) + 12) % 12;
}

/** Octava cientifica: C4 = MIDI 60. */
export function octaveOf(midi: Midi): number {
  return Math.floor(midi / 12) - 1;
}

const SHARP_NAMES_EN = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_NAMES_EN = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
const SHARP_NAMES_ES = ["Do", "Do#", "Re", "Re#", "Mi", "Fa", "Fa#", "Sol", "Sol#", "La", "La#", "Si"];
const FLAT_NAMES_ES = ["Do", "Reb", "Re", "Mib", "Mi", "Fa", "Solb", "Sol", "Lab", "La", "Sib", "Si"];

export type NoteNaming = "latin" | "english";

/**
 * Tonalidades que se escriben con bemoles. El criterio es el circulo de
 * quintas: desde Fa mayor hacia los bemoles. Determina si una tecla negra se
 * llama Fa# o Solb, que es lo que el usuario espera ver sobre la nota.
 */
const FLAT_MAJOR_KEYS = new Set([5, 10, 3, 8, 1, 6]); // F, Bb, Eb, Ab, Db, Gb
const FLAT_MINOR_KEYS = new Set([2, 7, 0, 5, 10, 3]); // Dm, Gm, Cm, Fm, Bbm, Ebm

export function keyPrefersFlats(keyRoot: number, isMinor: boolean): boolean {
  const root = ((keyRoot % 12) + 12) % 12;
  return isMinor ? FLAT_MINOR_KEYS.has(root) : FLAT_MAJOR_KEYS.has(root);
}

/**
 * Nombre de nota con octava, enarmonicamente coherente con la tonalidad.
 * `naming` cambia entre Do-Re-Mi y C-D-E (la app lo expone como ajuste).
 */
export function noteName(
  midi: Midi,
  options: {
    keyRoot?: number;
    keyIsMinor?: boolean;
    naming?: NoteNaming;
    withOctave?: boolean;
  } = {},
): string {
  const {
    keyRoot = 0,
    keyIsMinor = false,
    naming = "latin",
    withOctave = true,
  } = options;
  const flats = keyPrefersFlats(keyRoot, keyIsMinor);
  const table =
    naming === "latin"
      ? flats
        ? FLAT_NAMES_ES
        : SHARP_NAMES_ES
      : flats
        ? FLAT_NAMES_EN
        : SHARP_NAMES_EN;
  const name = table[pitchClass(midi)]!;
  return withOctave ? `${name}${octaveOf(midi)}` : name;
}

/**
 * Indice de tecla blanca acumulado. Sirve para dibujar el teclado: las blancas
 * se reparten uniformemente y las negras se colocan entre medias.
 */
export function whiteKeyIndex(midi: Midi): number {
  const whitePerOctave = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
  const octave = Math.floor(midi / 12);
  return octave * 7 + whitePerOctave[pitchClass(midi)]!;
}

/**
 * Serie armonica de una nota, en numeros MIDI fraccionarios.
 * El k-esimo parcial de f0 esta en f0 * k, es decir a 1200*log2(k) cents.
 * Se usa para suprimir falsos positivos por armonicos en el detector.
 */
export function harmonicMidis(fundamental: Midi, count = 8): number[] {
  const out: number[] = [];
  for (let k = 1; k <= count; k++) {
    out.push(fundamental + 12 * Math.log2(k));
  }
  return out;
}
