/**
 * Entrada por teclado MIDI (USB o Bluetooth).
 *
 * Es el camino preciso: el teclado dice exactamente que tecla y con que fuerza,
 * sin analisis de senal de por medio, asi que la confianza es siempre 1 y no
 * hay desviacion en cents que reportar. La latencia se reduce a la del
 * transporte, del orden de 1-3 ms por USB y 10-20 ms por Bluetooth LE.
 *
 * Mensajes que importan
 * ---------------------
 *   0x90 nota velocity   Note On   (velocity 0 cuenta como Note Off)
 *   0x80 nota velocity   Note Off
 *   0xB0 64  valor       Pedal de resonancia (>= 64 es pisado)
 *
 * El nibble bajo del byte de estado es el canal, que aqui se ignora: un piano
 * digital puede mandar por cualquiera y al usuario no le interesa.
 */

import { InputSource, type Midi, type PlayedNote } from "@anything-piano/core";

export const MIDI_NOTE_ON = 0x90;
export const MIDI_NOTE_OFF = 0x80;
export const MIDI_CONTROL_CHANGE = 0xb0;
export const MIDI_CC_SUSTAIN = 64;

export type MidiEvent =
  | { type: "noteOn"; note: PlayedNote }
  | { type: "noteOff"; midi: Midi; timeSec: number }
  | { type: "sustain"; down: boolean; timeSec: number };

/**
 * Traduce un mensaje MIDI crudo.
 *
 * @param data los tres bytes del mensaje.
 * @param timeSec instante en el reloj de la sesion.
 * @returns el evento, o null si el mensaje no interesa (reloj, aftertouch...).
 */
export function parseMidiMessage(
  data: Uint8Array | readonly number[],
  timeSec: number,
): MidiEvent | null {
  if (data.length < 2) return null;
  const status = data[0]! & 0xf0;
  const d1 = data[1]!;
  const d2 = data.length > 2 ? data[2]! : 0;

  switch (status) {
    case MIDI_NOTE_ON:
      // Un Note On con velocity 0 es un Note Off: muchos teclados lo usan asi
      // para poder encadenar mensajes con running status.
      if (d2 === 0) return { type: "noteOff", midi: d1, timeSec };
      return {
        type: "noteOn",
        note: {
          midi: d1,
          timeSec,
          velocity: d2,
          confidence: 1,
          source: InputSource.Midi,
        },
      };
    case MIDI_NOTE_OFF:
      return { type: "noteOff", midi: d1, timeSec };
    case MIDI_CONTROL_CHANGE:
      if (d1 === MIDI_CC_SUSTAIN) {
        return { type: "sustain", down: d2 >= 64, timeSec };
      }
      return null;
    default:
      return null;
  }
}

/** Lo minimo de la Web MIDI API que hace falta, para poder simularla en tests. */
export interface MidiInputLike {
  id: string;
  name: string | null;
  onmidimessage: ((event: { data: Uint8Array; timeStamp: number }) => void) | null;
}

export interface MidiAccessLike {
  inputs: { values(): IterableIterator<MidiInputLike> };
  onstatechange: ((event: unknown) => void) | null;
}

/**
 * Conecta todos los teclados disponibles y reenvia sus eventos.
 *
 * Se suscribe a todas las entradas a la vez en lugar de pedir al usuario que
 * elija una: lo habitual es tener una sola, y cuando hay varias (un teclado y
 * un modulo) lo que el usuario espera es que funcionen ambas.
 */
export class MidiKeyboardBridge {
  private readonly inputs = new Map<string, MidiInputLike>();

  constructor(
    private readonly access: MidiAccessLike,
    private readonly onEvent: (event: MidiEvent) => void,
    /** Convierte el timeStamp del navegador (ms) al reloj de la sesion (s). */
    private readonly toSessionSec: (timeStampMs: number) => number,
  ) {
    this.refresh();
    this.access.onstatechange = () => this.refresh();
  }

  /** Nombres de los teclados conectados, para mostrarlos en ajustes. */
  get connectedNames(): string[] {
    return [...this.inputs.values()].map((i) => i.name ?? i.id);
  }

  private refresh(): void {
    for (const input of this.access.inputs.values()) {
      if (this.inputs.has(input.id)) continue;
      this.inputs.set(input.id, input);
      input.onmidimessage = (event) => {
        const parsed = parseMidiMessage(event.data, this.toSessionSec(event.timeStamp));
        if (parsed) this.onEvent(parsed);
      };
    }
  }

  dispose(): void {
    for (const input of this.inputs.values()) input.onmidimessage = null;
    this.inputs.clear();
    this.access.onstatechange = null;
  }
}
