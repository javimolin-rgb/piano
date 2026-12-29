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
  /**
   * Si el navegador trae Web MIDI siquiera.
   *
   * Safari no lo implementa, ni en Mac ni en iPad, asi que en una tableta no
   * tenerlo es lo normal y no un fallo: avisar de ello en un banner permanente
   * seria quitarle una franja de pantalla al piano roll para contar algo que
   * no tiene arreglo y que a quien toca con el microfono no le afecta.
   */
  midiSupported: boolean;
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
    midiSupported:
      typeof navigator !== "undefined" &&
      "requestMIDIAccess" in (navigator as object),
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
      setStatus((prev) => ({ ...prev, midiSupported: false, midiError: null }));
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
    let releaseTimers: Map<number, ReturnType<typeof setTimeout>> | null = null;

    (async () => {
      try {
        if (!window.isSecureContext) {
          // getUserMedia solo existe en contexto seguro. Es el fallo tipico al
          // abrir la app por IP en el movil para probarla desde el portatil.
          throw new Error(
            "El microfono necesita una conexion segura (https). Abre la app por https o en localhost.",
          );
        }
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("Este navegador no da acceso al microfono.");
        }
        if (typeof AudioWorkletNode === "undefined") {
          throw new Error(
            "Este navegador no soporta AudioWorklet, que es lo que usa el detector. " +
              "Actualiza el sistema, o toca con el teclado de pantalla o un teclado MIDI.",
          );
        }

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
        // En iOS el contexto nace suspendido aunque venga de un gesto, y un
        // contexto suspendido no entrega un solo bloque: el microfono parece
        // abierto -- el indicador naranja se enciende -- y no se oye nada.
        if (context.state === "suspended") await context.resume();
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
        /**
         * Momento de sesion en que el detector empezo a contar.
         *
         * El detector fecha cada nota en su propio reloj, contado desde el
         * primer bloque de audio que recibe, y esa marca es la buena: esta
         * corregida al instante real del ataque. Antes se tiraba y se
         * sustituia por "ahora", la hora de llegada, que con el detector
         * actual es otra cosa: identificar la altura exige oir una fraccion
         * del atomo de la CQT, y una nota grave no se confirma hasta 600 ms
         * despues de pulsarla. Refechandola al llegar, un La2 entraba 600 ms
         * tarde y en modo seguir se contaba como fallo habiendola tocado bien.
         *
         * Anclando el cero del detector al reloj de sesion, el retardo de
         * identificacion deja de afectar a la marca de tiempo: solo retrasa
         * cuando se entera la app, que es lo que no se puede evitar.
         */
        let detectorEpochSessionSec: number | null = null;

        /**
         * Un piano no avisa de que se ha soltado una tecla.
         *
         * El MIDI manda un mensaje al soltar; el aire no. Y sin nada que lo
         * supla, cada nota oida se quedaba encendida para siempre: a los dos
         * minutos de tocar, el teclado de la pantalla estaba entero iluminado y
         * el motor creia que el alumno tenia las diez notas pulsadas a la vez.
         *
         * Averiguarlo de verdad -- mirar si la tecla sigue sonando -- costaria
         * analizar continuamente, y el detector analiza solo en los ataques
         * justamente para no hacerlo. Asi que se suelta por tiempo, y el tiempo
         * sale del propio detector: su ventana de analisis es el atomo de la
         * CQT en esa zona del teclado, 98 ms en Do5 y 467 en La2, que es
         * exactamente la escala a la que esa nota deja de dar evidencia fresca.
         * Tres de esos atomos, con medio segundo de suelo para que una nota
         * suelta no parpadee.
         *
         * Es una aproximacion y se dice: una nota muy corta se vera encendida
         * mas de lo que sono. Lo que no pasa es lo de antes, que era quedarse
         * encendida para siempre.
         */
        const sueltas = new Map<number, ReturnType<typeof setTimeout>>();
        const soltarMasTarde = (midi: number): void => {
          const pendiente = sueltas.get(midi);
          if (pendiente !== undefined) clearTimeout(pendiente);
          const holdSec = Math.max(0.5, 3 * detector.windowSecFor(midi));
          sueltas.set(
            midi,
            setTimeout(() => {
              sueltas.delete(midi);
              latest.current.onNoteOff?.(midi);
            }, holdSec * 1000),
          );
        };
        releaseTimers = sueltas;

        node.port.onmessage = (event: MessageEvent<Float32Array>) => {
          const block = event.data;

          // Vumetro: se promedia y se publica unas pocas veces por segundo, no
          // en cada bloque, porque cada publicacion es un re-render.
          let sumSquares = 0;
          for (let i = 0; i < block.length; i += 1) sumSquares += block[i]! * block[i]!;
          levelAccumulator += Math.sqrt(sumSquares / Math.max(1, block.length));
          levelCount += 1;
          // Cada cuantos bloques se publica. A 48 kHz llegan 375 bloques de 128
          // por segundo, asi que 32 son unas doce publicaciones por segundo:
          // bastante para que el indicador se vea vivo y poco para que el
          // repintado estorbe al audio.
          if (levelCount >= 32) {
            const level = Math.min(1, (levelAccumulator / levelCount) * 6);
            levelAccumulator = 0;
            levelCount = 0;
            // El margen para publicar tiene que ser MAS FINO que los niveles
            // que se quieren distinguir. Estaba en 0,02, y eso dejaba ciego
            // justo el caso que importa: un piano tocado flojo da un nivel de
            // 0,012, nunca cruzaba el margen y el indicador se quedaba a cero
            // para siempre. Desde fuera se veia como "el microfono no oye".
            setStatus((prev) => (Math.abs(prev.micLevel - level) > 0.002
              ? { ...prev, micLevel: level }
              : prev));
          }

          // El cero del detector es el primer bloque que recibe. Se ancla al
          // reloj de sesion restando lo que ese bloque ya habia avanzado.
          if (detectorEpochSessionSec === null) {
            detectorEpochSessionSec = latest.current.nowSessionSec() - detector.currentTimeSec;
          }

          for (const detected of detector.process(block)) {
            latest.current.onNoteOn({
              ...detected,
              timeSec: detectorEpochSessionSec + detected.timeSec,
              source: InputSource.Microphone,
            });
            soltarMasTarde(detected.midi);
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
            micError: describeMicError(error),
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
      // Al cerrar el microfono se sueltan las notas que quedasen sonando: si no,
      // se quedan encendidas en el teclado despues de apagarlo.
      if (releaseTimers) {
        for (const [midi, timer] of releaseTimers) {
          clearTimeout(timer);
          latest.current.onNoteOff?.(midi);
        }
        releaseTimers.clear();
      }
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

/**
 * Traduce el error del navegador a algo accionable.
 *
 * Los nombres que lanza `getUserMedia` son los mismos en todos los navegadores
 * pero no dicen nada a quien los lee, y en un iPad el caso frecuente
 * -- permiso denegado una vez y recordado -- se arregla en un sitio que no es
 * evidente.
 */
function describeMicError(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return (
        "No diste permiso al microfono. En un iPad se vuelve a pedir desde " +
        "Ajustes > Safari > Microfono, o manteniendo pulsado el icono de la app."
      );
    case "NotFoundError":
    case "OverconstrainedError":
      return "No hay ningun microfono disponible.";
    case "NotReadableError":
      return "Otra app esta usando el microfono. Cierrala e intentalo otra vez.";
    default:
      return error instanceof Error ? error.message : "No se pudo abrir el microfono";
  }
}
