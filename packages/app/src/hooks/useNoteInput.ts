/**
 * Entrada de notas: teclado MIDI, microfono y teclado en pantalla.
 *
 * Las tres fuentes se unifican en un unico flujo de `PlayedNote`, que es lo que
 * el motor de practica espera. Al motor le da igual de donde viene la nota: lo
 * que cambia entre fuentes es la *latencia* y la *confianza*, y las dos viajan
 * dentro de la propia nota.
 *
 * Por que el microfono importa tanto
 * ----------------------------------
 * Es lo que permite usar la app con un piano acustico sin un solo cable, que es
 * la promesa del producto. Tambien es la fuente dificil: hay que decidir que
 * nota ha sonado a partir de un espectro con armonicos, en una habitacion con
 * ruido, y hacerlo lo bastante rapido como para que el modo espera no parezca
 * lento.
 *
 * El detector corre en el hilo principal y el worklet solo reenvia bloques. Es
 * deliberado: `MicrophoneNoteDetector` reserva memoria al analizar, y reservar
 * memoria dentro del hilo de audio es la receta para los cortes. El worklet se
 * limita a copiar el bloque y mandarlo, que es trabajo acotado.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { InputSource, type Midi, type PlayedNote } from "@anything-piano/core";
import { MicrophoneNoteDetector, MidiKeyboardBridge, type MidiAccessLike } from "@anything-piano/dsp";

/** El worklet solo copia el bloque y lo manda; nada de analisis en el hilo de audio. */
const FORWARDER_SOURCE = `
class BlockForwarder extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) this.port.postMessage(new Float32Array(channel));
    return true;
  }
}
registerProcessor('block-forwarder', BlockForwarder);
`;

export type InputKind = "midi" | "microphone" | "touch";

export interface InputStatus {
  midiDevices: string[];
  midiError: string | null;
  micActive: boolean;
  micError: string | null;
  /** Nivel de entrada 0..1, para pintar el vumetro de la calibracion. */
  micLevel: number;
}

export interface NoteInputOptions {
  /** Se llama con cada nota tocada, venga de donde venga. */
  onNoteOn: (note: PlayedNote) => void;
  onNoteOff?: (midi: Midi) => void;
  /** Convierte el reloj del navegador en el reloj de sesion del motor. */
  toSessionSec: (timeStampMs: number) => number;
  /** Tiempo de sesion actual, para fechar las notas del micro y del tacto. */
  nowSessionSec: () => number;
  enableMidi: boolean;
  enableMicrophone: boolean;
  /** Afinacion de referencia, que la calibracion puede mover. */
  a4: number;
}

export function useNoteInput(options: NoteInputOptions) {
  const [status, setStatus] = useState<InputStatus>({
    midiDevices: [],
    midiError: null,
    micActive: false,
    micError: null,
    micLevel: 0,
  });

  // Las opciones se guardan en una referencia para que los manejadores no haya
  // que volver a registrarlos cada vez que cambia una: desconectar y reconectar
  // el microfono en mitad de una sesion se oye.
  const latest = useRef(options);
  latest.current = options;

  // -- MIDI ------------------------------------------------------------

  useEffect(() => {
    if (!options.enableMidi) return;
    const navigatorWithMidi = navigator as Navigator & {
      requestMIDIAccess?: () => Promise<MIDIAccess>;
    };
    if (!navigatorWithMidi.requestMIDIAccess) {
      setStatus((prev) => ({ ...prev, midiError: "Este navegador no admite Web MIDI" }));
      return;
    }

    let bridge: MidiKeyboardBridge | null = null;
    let cancelled = false;

    navigatorWithMidi
      .requestMIDIAccess()
      .then((access) => {
        if (cancelled) return;
        const names: string[] = [];
        access.inputs.forEach((input) => names.push(input.name ?? input.id));
        setStatus((prev) => ({ ...prev, midiDevices: names, midiError: null }));

        // `MIDIAccess` del DOM encaja con `MidiAccessLike` en tiempo de
        // ejecucion, pero TypeScript lo rechaza: `onmidimessage` es una
        // *propiedad* de tipo funcion, y esas se comparan de forma
        // contravariante, asi que un manejador que acepta el evento concreto del
        // DOM no vale donde se espera uno que acepta la forma minima. El puente
        // solo *escribe* ese manejador, nunca lo lee, asi que la conversion es
        // segura. Se hace aqui, en la frontera, y no relajando `MidiAccessLike`:
        // ese tipo minimo es lo que permite probar el puente con un teclado
        // falso, sin navegador.
        bridge = new MidiKeyboardBridge(
          access as unknown as MidiAccessLike,
          (event) => {
            if (event.type === "noteOn") latest.current.onNoteOn(event.note);
            else if (event.type === "noteOff") latest.current.onNoteOff?.(event.midi);
          },
          (timeStampMs) => latest.current.toSessionSec(timeStampMs),
        );
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setStatus((prev) => ({
            ...prev,
            midiError: error instanceof Error ? error.message : "No se pudo abrir MIDI",
          }));
        }
      });

    return () => {
      cancelled = true;
      bridge?.dispose();
    };
  }, [options.enableMidi]);

  // -- Microfono -------------------------------------------------------

  useEffect(() => {
    if (!options.enableMicrophone) {
      setStatus((prev) => ({ ...prev, micActive: false }));
      return;
    }

    let context: AudioContext | null = null;
    let stream: MediaStream | null = null;
    let node: AudioWorkletNode | null = null;
    let cancelled = false;
    let workletUrl: string | null = null;

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            // Nada de procesado por el camino: la cancelacion de eco y la
            // supresion de ruido estan pensadas para la voz y se comen justo los
            // armonicos con los que se identifica una nota de piano. El control
            // automatico de ganancia es aun peor, porque falsea la dinamica y
            // con ella la velocidad que se le asigna a cada nota.
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        if (cancelled) return;

        context = new AudioContext({ latencyHint: "interactive" });
        workletUrl = URL.createObjectURL(
          new Blob([FORWARDER_SOURCE], { type: "application/javascript" }),
        );
        await context.audioWorklet.addModule(workletUrl);
        if (cancelled) return;

        const detector = new MicrophoneNoteDetector({
          sampleRate: context.sampleRate,
          a4: latest.current.a4,
        });

        node = new AudioWorkletNode(context, "block-forwarder");
        let levelAccumulator = 0;
        let levelCount = 0;

        node.port.onmessage = (event: MessageEvent<Float32Array>) => {
          const block = event.data;

          // Vumetro: se promedia y se publica unas pocas veces por segundo, no
          // en cada bloque, porque cada publicacion es un re-render.
          let sumSquares = 0;
          for (let i = 0; i < block.length; i += 1) sumSquares += block[i]! * block[i]!;
          levelAccumulator += Math.sqrt(sumSquares / Math.max(1, block.length));
          levelCount += 1;
          if (levelCount >= 8) {
            const level = Math.min(1, (levelAccumulator / levelCount) * 6);
            levelAccumulator = 0;
            levelCount = 0;
            setStatus((prev) => (Math.abs(prev.micLevel - level) > 0.02
              ? { ...prev, micLevel: level }
              : prev));
          }

          for (const detected of detector.process(block)) {
            // El detector fecha la nota en su propio reloj, contado desde que
            // empezo a recibir audio. Lo que el motor necesita es tiempo de
            // sesion, asi que se vuelve a fechar en el momento de llegada: el
            // desfase que introduce eso es la latencia del detector, y de
            // compensarla se encarga la calibracion.
            latest.current.onNoteOn({
              ...detected,
              timeSec: latest.current.nowSessionSec(),
              source: InputSource.Microphone,
            });
          }
        };

        context.createMediaStreamSource(stream).connect(node);
        // El worklet no produce salida, pero algunos navegadores no procesan un
        // nodo que no llega al destino. Se conecta a traves de un silenciador.
        const silence = context.createGain();
        silence.gain.value = 0;
        node.connect(silence).connect(context.destination);

        setStatus((prev) => ({ ...prev, micActive: true, micError: null }));
      } catch (error: unknown) {
        if (!cancelled) {
          setStatus((prev) => ({
            ...prev,
            micActive: false,
            micError:
              error instanceof Error ? error.message : "No se pudo abrir el microfono",
          }));
        }
      }
    })();

    return () => {
      cancelled = true;
      node?.port.close();
      node?.disconnect();
      stream?.getTracks().forEach((track) => track.stop());
      void context?.close();
      if (workletUrl) URL.revokeObjectURL(workletUrl);
    };
  }, [options.enableMicrophone, options.a4]);

  // -- Teclado en pantalla ---------------------------------------------

  const playTouch = useCallback((midi: Midi, velocity = 96) => {
    latest.current.onNoteOn({
      midi,
      timeSec: latest.current.nowSessionSec(),
      velocity,
      confidence: 1,
      source: InputSource.Touch,
    });
  }, []);

  const releaseTouch = useCallback((midi: Midi) => {
    latest.current.onNoteOff?.(midi);
  }, []);

  return useMemo(
    () => ({ status, playTouch, releaseTouch }),
    [status, playTouch, releaseTouch],
  );
}
