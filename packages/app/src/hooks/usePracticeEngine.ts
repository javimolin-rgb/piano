/**
 * Puente entre el motor de practica y React.
 *
 * El motor es una maquina de estados pura que no sabe nada de pantallas: recibe
 * pulsos de reloj y notas, y devuelve el estado a dibujar. Este hook le pone
 * alrededor las tres cosas que le faltan para ser una app: un reloj, el sonido
 * del acompanamiento y una forma de que React se entere.
 *
 * El estado se publica, el tiempo no
 * ----------------------------------
 * `songTimeSec` cambia sesenta veces por segundo. Meterlo en el estado de React
 * seria pedir sesenta renders por segundo de toda la pantalla. En vez de eso, el
 * tiempo se deja en una referencia que el piano roll lee directamente desde su
 * propio bucle de dibujo, y por el estado de React solo pasa lo que de verdad
 * cambia de vez en cuando: si esta esperando, que notas faltan, la puntuacion.
 *
 * El resultado es que mover el cursor cuesta cero renders, y solo se re-renderiza
 * cuando pasa algo que la interfaz tiene que reflejar.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PracticeEngine,
  type PracticeOptions,
  type PracticeState,
  type Midi,
  type PlayedNote,
  type ScoreNote,
  type Song,
} from "@anything-piano/core";
import type { AudioEngine } from "../lib/audio-engine";

export interface UsePracticeEngine {
  state: PracticeState;
  /** Tiempo de cancion vivo, para quien dibuje por su cuenta. No provoca renders. */
  songTimeRef: React.MutableRefObject<number>;
  running: boolean;
  start: () => void;
  pause: () => void;
  restart: () => void;
  noteOn: (note: PlayedNote) => void;
  noteOff: (midi: Midi) => void;
  setOptions: (patch: Partial<PracticeOptions>) => void;
  /** Notas que el motor toca por su cuenta, para dibujarlas distinto. */
  accompaniment: ScoreNote[];
  /**
   * Reloj de sesion del motor, en segundos.
   *
   * Lo expone el hook porque las notas que llegan de fuera tienen que fecharse
   * en *este* reloj y no en otro. El motor cuenta desde cero al pulsar "Tocar",
   * mientras que `performance.now()` lleva corriendo desde que se abrio la
   * pestaña: fechar una nota con el segundo reloj la situa miles de segundos en
   * el futuro, y el emparejador la descarta por estar fuera de ventana. El
   * sintoma es desconcertante -- la tecla correcta no hace nada -- y la causa no
   * se ve en ninguna de las dos piezas por separado.
   */
  sessionNow: () => number;
  /** Convierte una marca de `performance.now()` (en ms) al reloj de sesion. */
  toSessionSec: (timeStampMs: number) => number;
  /** Pulsos que faltan de la cuenta atras, o 0 si ya empezo la pieza. */
  countInBeatsLeft: number;
}

export function usePracticeEngine(
  song: Song,
  initialOptions: Partial<PracticeOptions>,
  audio: AudioEngine,
): UsePracticeEngine {
  const engineRef = useRef<PracticeEngine | null>(null);
  if (engineRef.current === null) {
    engineRef.current = new PracticeEngine(song, initialOptions);
  }
  const engine = engineRef.current;

  const [state, setState] = useState<PracticeState>(() => engine.state);
  const [running, setRunning] = useState(false);
  const [countInBeatsLeft, setCountInBeatsLeft] = useState(0);
  const songTimeRef = useRef(0);

  // Referencias del bucle de reloj.
  const frameRef = useRef<number | null>(null);
  const originRef = useRef(0);
  const elapsedRef = useRef(0);
  const scheduledRef = useRef(new Set<number>());

  const accompaniment = useMemo(() => engine.accompanimentNotes, [engine, state.stats.notesExpected]);

  /**
   * Programa el acompanamiento que entra en la proxima ventana.
   *
   * Se programa por adelantado contra el reloj de audio -- no se dispara "cuando
   * toca" desde el bucle de dibujo -- porque el bucle de dibujo se retrasa
   * cuando hay muchas notas en pantalla, y un acompanamiento que se arrastra
   * justo en los pasajes densos es peor que no tenerlo.
   *
   * En modo espera el tiempo de cancion se congela, asi que una nota ya
   * programada podria sonar mientras el cursor no avanza. Se acepta: la ventana
   * es de 200 ms y el acompanamiento suena un pelo antes de que el alumno
   * resuelva el evento, que es lo que haria un profesor.
   */
  const scheduleAccompaniment = useCallback(
    (songTime: number, speed: number) => {
      if (!audio.ready) return;
      const horizon = 0.2;
      for (const note of accompaniment) {
        if (note.startSec < songTime || note.startSec > songTime + horizon) continue;
        if (scheduledRef.current.has(note.id)) continue;
        scheduledRef.current.add(note.id);
        const delaySec = (note.startSec - songTime) / speed;
        audio.playNote(
          note.midi,
          audio.currentTime + delaySec,
          (note.endSec - note.startSec) / speed,
          note.velocity,
        );
      }
    },
    [accompaniment, audio],
  );

  const speedRef = useRef(initialOptions.speed ?? 1);
  const opcionesRef = useRef<Partial<PracticeOptions>>(initialOptions);
  const clickedBeatsRef = useRef(new Set<number>());

  /**
   * Metronomo de la cuenta atras.
   *
   * La cuenta atras del motor hace que el tiempo de cancion empiece en negativo:
   * a 100 bpm con cuatro pulsos, la pieza arranca en -2,4 s. Sin nada que suene
   * ni se vea durante ese par de segundos, pulsar "Tocar" parece no hacer nada y
   * la primera nota pilla a contratiempo. Los clics marcan el pulso que la
   * cancion va a llevar, que es justo para lo que sirve una cuenta atras.
   */
  const scheduleCountIn = useCallback(
    (songTime: number, secPerBeat: number) => {
      if (!audio.ready || songTime >= 0) return;
      const beat = Math.ceil(-songTime / secPerBeat);
      if (clickedBeatsRef.current.has(beat)) return;
      clickedBeatsRef.current.add(beat);
      // El acento cae en el pulso que coincide con el arranque de la pieza.
      audio.playClick(0, beat === 1);
    },
    [audio],
  );

  const loop = useCallback(() => {
    const engineNow = engineRef.current;
    if (!engineNow) return;

    const sessionSec = elapsedRef.current + (performance.now() - originRef.current) / 1000;
    const next = engineNow.tick(sessionSec);
    songTimeRef.current = next.songTimeSec;
    scheduleCountIn(next.songTimeSec, 60 / song.tempoBpm / speedRef.current);
    scheduleAccompaniment(next.songTimeSec, speedRef.current);

    setState((prev) => (hasVisibleChange(prev, next) ? next : prev));

    // La cuenta atras si pasa por el estado de React, pero solo cuando cambia de
    // pulso entero: son cuatro cambios en dos segundos, no sesenta por segundo.
    const beatsLeft =
      next.songTimeSec < 0
        ? Math.ceil(-next.songTimeSec / (60 / song.tempoBpm / speedRef.current))
        : 0;
    setCountInBeatsLeft((prev) => (prev === beatsLeft ? prev : beatsLeft));

    if (next.finished) {
      setRunning(false);
      elapsedRef.current = sessionSec;
      frameRef.current = null;
      return;
    }
    frameRef.current = requestAnimationFrame(loop);
  }, [scheduleAccompaniment, scheduleCountIn, song.tempoBpm]);

  const start = useCallback(() => {
    if (frameRef.current !== null) return;
    void audio.resume();
    originRef.current = performance.now();
    setRunning(true);
    frameRef.current = requestAnimationFrame(loop);
  }, [audio, loop]);

  const pause = useCallback(() => {
    if (frameRef.current === null) return;
    cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    elapsedRef.current += (performance.now() - originRef.current) / 1000;
    setRunning(false);
  }, []);

  const restart = useCallback(() => {
    pause();
    engineRef.current = new PracticeEngine(song, {
      ...opcionesRef.current,
      speed: speedRef.current,
    });
    elapsedRef.current = 0;
    songTimeRef.current = 0;
    scheduledRef.current.clear();
    clickedBeatsRef.current.clear();
    setState(engineRef.current.state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pause, song]);

  useEffect(() => () => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
  }, []);

  /**
   * Tiempo de sesion actual.
   *
   * Mientras corre, se mide desde el origen del ultimo arranque; en pausa, se
   * queda en lo acumulado. Asi una nota tocada con la sesion en pausa no salta
   * hacia adelante.
   */
  const sessionNow = useCallback(() => {
    if (frameRef.current === null) return elapsedRef.current;
    return elapsedRef.current + (performance.now() - originRef.current) / 1000;
  }, []);

  const toSessionSec = useCallback((timeStampMs: number) => {
    if (frameRef.current === null) return elapsedRef.current;
    return elapsedRef.current + (timeStampMs - originRef.current) / 1000;
  }, []);

  const noteOn = useCallback((note: PlayedNote) => {
    const engineNow = engineRef.current;
    if (!engineNow) return;
    const next = engineNow.noteOn(note);
    songTimeRef.current = next.songTimeSec;
    setState(next);
  }, []);

  const noteOff = useCallback((midi: Midi) => {
    engineRef.current?.noteOff(midi);
  }, []);

  const setOptions = useCallback((patch: Partial<PracticeOptions>) => {
    if (patch.speed !== undefined) speedRef.current = patch.speed;
    // Las opciones vigentes se guardan aparte: "Reiniciar" tiene que rehacer
    // el motor con *estas*, no con las que habia al abrir la cancion. Sin
    // esto, reiniciar en la parte 3 devolvia a la parte 1 en silencio.
    opcionesRef.current = { ...opcionesRef.current, ...patch };
    engineRef.current?.setOptions(patch);
    // Al cambiar de mano, de dificultad o de parte, el acompanamiento es otro
    // y el reloj puede haber saltado: lo ya programado se olvida para que la
    // seleccion nueva pueda sonar.
    if (
      patch.handFilter !== undefined ||
      patch.difficulty !== undefined ||
      patch.sectionIndex !== undefined
    ) {
      scheduledRef.current.clear();
      clickedBeatsRef.current.clear();
    }
    const current = engineRef.current?.state;
    if (current) {
      // El reloj de la pantalla sigue al del motor incluso en pausa: cambiar
      // de parte con la cancion parada tiene que mover el piano roll ya, sin
      // esperar a que alguien pulse "Tocar".
      songTimeRef.current = current.songTimeSec;
      setState(current);
    }
  }, []);

  return {
    state,
    songTimeRef,
    running,
    start,
    pause,
    restart,
    noteOn,
    noteOff,
    setOptions,
    accompaniment,
    sessionNow,
    toSessionSec,
    countInBeatsLeft,
  };
}

/**
 * Decide si el estado nuevo cambia algo que se vea.
 *
 * El motor devuelve un estado completo en cada pulso, sesenta veces por segundo,
 * pero casi siempre es el mismo salvo por `songTimeSec`, que el piano roll lee
 * aparte. Comparando lo que de verdad se dibuja se evita re-renderizar la
 * pantalla entera en cada fotograma.
 */
function hasVisibleChange(prev: PracticeState, next: PracticeState): boolean {
  return (
    prev.isWaiting !== next.isWaiting ||
    prev.currentEventIndex !== next.currentEventIndex ||
    prev.finished !== next.finished ||
    prev.stats.notesHit !== next.stats.notesHit ||
    prev.stats.notesMissed !== next.stats.notesMissed ||
    prev.stats.notesExtra !== next.stats.notesExtra ||
    prev.pendingMidis.length !== next.pendingMidis.length ||
    prev.satisfiedMidis.length !== next.satisfiedMidis.length
  );
}
