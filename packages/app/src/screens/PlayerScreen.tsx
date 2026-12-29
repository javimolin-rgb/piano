/**
 * Pantalla de practica: piano roll, teclado, marcador y controles.
 *
 * Es donde se junta todo. La estructura responde a como se mira: el piano roll
 * ocupa el centro porque es lo que se lee, el teclado va pegado abajo porque es
 * donde aterrizan las notas, y los controles quedan a un lado para poder
 * cambiarlos sin tapar la musica.
 *
 * El rango de teclas se calcula una vez por cancion
 * ------------------------------------------------
 * Dibujar las 88 teclas siempre dejaria las notas en un carril de dos pixeles en
 * un movil. Se dibuja solo el rango que la pieza usa, con un margen, y ese rango
 * lo comparten el roll y el teclado para que la nota caiga sobre su tecla.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Difficulty,
  Hand,
  HandFilter,
  PracticeMode,
  PIANO_HIGHEST_MIDI,
  PIANO_LOWEST_MIDI,
  survivesDifficulty,
  type Midi,
  type Song,
} from "@anything-piano/core";
import { Controls } from "../components/Controls";
import { Hud } from "../components/Hud";
import { Keyboard } from "../components/Keyboard";
import { AvisoDeMicrofono } from "../components/AvisoDeMicrofono";
import { PianoRoll } from "../components/PianoRoll";
import { usePracticeEngine } from "../hooks/usePracticeEngine";
import { useNoteInput } from "../hooks/useNoteInput";
import { REPETICIONES_POR_SECCION } from "../lib/progreso";
import type { AudioEngine } from "../lib/audio-engine";

export interface PlayerScreenProps {
  song: Song;
  audio: AudioEngine;
  /** Parte que se practica; `null` es la cancion entera. */
  seccionInicial: number | null;
  difficulty: Difficulty;
  onDifficulty: (nivel: Difficulty) => void;
  /**
   * Avisa de cada vuelta completa para que se guarde el progreso.
   *
   * Lleva la parte porque el reproductor puede cambiar de una a otra sin
   * volver atras: sin ese dato, las vueltas de la parte 2 se apuntaban en la
   * 1, que es la que estaba al entrar.
   */
  onRepeticiones: (seccion: number, hechas: number) => void;
  /** Latencia de entrada medida en la calibracion, en ms. */
  inputLatencyMs: number;
  a4: number;
  onBack: () => void;
  onCalibrate: () => void;
}

/** Semitonos de teclado que se ven siempre: cuatro octavas. */
const ALCANCE_MINIMO = 48;
/** Margen de teclas a cada lado del rango que la pieza usa. */
const RANGE_PADDING = 2;

/** Lo que se practica, dicho en una linea antes de empezar. */
const ETIQUETA_DE_MANO: Record<HandFilter, string> = {
  [HandFilter.Both]: "Las dos manos",
  [HandFilter.LeftOnly]: "Solo mano izquierda",
  [HandFilter.RightOnly]: "Solo mano derecha",
};

export function PlayerScreen(props: PlayerScreenProps) {
  const { song, audio, inputLatencyMs, a4 } = props;

  // Los ajustes empiezan cerrados: quien abre una cancion quiere tocarla, no
  // configurarla, y los valores por defecto ya sirven para empezar.
  const [ajustesAbiertos, setAjustesAbiertos] = useState(false);
  const [mode, setMode] = useState(PracticeMode.Wait);
  const [handFilter, setHandFilter] = useState(HandFilter.Both);
  // La dificultad vive fuera: se elige en la pantalla de partes y tiene que
  // seguir elegida al entrar y salir de cada una.
  const { difficulty, onDifficulty: setDifficulty } = props;
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(false);
  const [sectionIndex, setSectionIndex] = useState<number | null>(props.seccionInicial);
  // Practicar una parte son varias vueltas; la cancion entera, una sola. Ahi
  // esta la diferencia entre aprender una frase y tocarla de corrido.
  const repetitions = sectionIndex === null ? 1 : REPETICIONES_POR_SECCION;
  const [showFingers, setShowFingers] = useState(true);
  // Los nombres vienen encendidos. Quien se sienta por primera vez delante de
  // una pieza no sabe que tecla es cada barra; quien ya lo sabe los apaga una
  // vez. El coste de equivocarse es muy distinto en cada sentido.
  const [showNoteNames, setShowNoteNames] = useState(true);
  const [nombresEnTeclado, setNombresEnTeclado] = useState(false);
  const [showChords, setShowChords] = useState(true);
  const [useMic, setUseMic] = useState(false);
  const [held, setHeld] = useState<Midi[]>([]);

  const engine = usePracticeEngine(
    song,
    {
      mode,
      handFilter,
      difficulty,
      speed,
      loop,
      sectionIndex,
      repetitions,
      matcher: { inputLatencyMs },
    },
    audio,
  );

  const { state, songTimeRef, running, start, pause, restart, noteOn, noteOff, setOptions } = engine;

  // Los cambios de opcion van al motor en caliente: crear un motor nuevo
  // perderia la puntuacion y devolveria el cursor al principio, y quien baja la
  // velocidad en mitad de un pasaje quiere seguir donde estaba.
  useEffect(() => {
    setOptions({ mode, handFilter, difficulty, speed, loop, sectionIndex, repetitions });
  }, [mode, handFilter, difficulty, speed, loop, sectionIndex, repetitions, setOptions]);

  // Cada vuelta completa se apunta. Se avisa al subir la cuenta y no al
  // terminar la tanda: quien deja la seccion a las dos vueltas vuelve manana y
  // encuentra dos hechas, no cero.
  const { onRepeticiones } = props;
  const vueltasAvisadas = useRef(0);
  useEffect(() => {
    if (sectionIndex !== null && state.repetitionsDone > vueltasAvisadas.current) {
      vueltasAvisadas.current = state.repetitionsDone;
      onRepeticiones(sectionIndex, state.repetitionsDone);
    }
  }, [state.repetitionsDone, sectionIndex, onRepeticiones]);

  /**
   * La parte que toca despues de esta. Es la siguiente por orden, no la
   * siguiente sin aprender: quien acaba de terminar la parte 3 espera la 4,
   * aunque se dejara la 1 a medias hace una semana.
   */
  const siguienteParte =
    sectionIndex !== null && sectionIndex + 1 < song.sections.length ? sectionIndex + 1 : null;

  // Cambiar de parte no reinicia el motor a mano: basta con decirle cual es,
  // porque el motor ya coloca el reloj al principio de la parte nueva y pone
  // las vueltas a cero. Reiniciar ademas volveria a la parte de antes, que es
  // la que el motor tenia cuando nacio.
  const irA = useCallback((parte: number | null) => {
    vueltasAvisadas.current = 0;
    setSectionIndex(parte);
  }, []);

  /**
   * Oir la parte antes de tocarla.
   *
   * Aprender de oido lo que suena es la mitad del trabajo: con las notas
   * cayendo pero sin haber oido nunca la frase, el alumno acierta las teclas
   * sin saber que esta tocando. Suena la parte, al tempo elegido y con el
   * arreglo elegido, para que lo que se oye sea lo que luego hay que tocar.
   */
  const [sonando, setSonando] = useState(false);
  const finDeEscucha = useRef<number | null>(null);

  const escuchar = useCallback(() => {
    if (sonando) {
      audio.detenerTodo();
      if (finDeEscucha.current !== null) clearTimeout(finDeEscucha.current);
      setSonando(false);
      return;
    }
    void audio.resume().then(() => {
      const parte = sectionIndex === null ? null : song.sections[sectionIndex];
      const desde = parte ? parte.startSec : 0;
      const hasta = parte ? parte.endSec : song.durationSec;
      const t0 = audio.currentTime + 0.15;
      for (const nota of song.notes) {
        if (nota.startSec < desde || nota.startSec >= hasta) continue;
        if (!survivesDifficulty(nota, difficulty)) continue;
        if (handFilter === HandFilter.LeftOnly && nota.hand !== Hand.Left) continue;
        if (handFilter === HandFilter.RightOnly && nota.hand !== Hand.Right) continue;
        audio.playNote(
          nota.midi,
          t0 + (nota.startSec - desde) / speed,
          (nota.endSec - nota.startSec) / speed,
          nota.velocity,
        );
      }
      setSonando(true);
      finDeEscucha.current = window.setTimeout(
        () => setSonando(false),
        ((hasta - desde) / speed + 1) * 1000,
      );
    });
  }, [audio, difficulty, handFilter, sectionIndex, song, sonando, speed]);

  // Empezar a tocar calla la escucha: oir la pieza encima de lo que uno toca
  // es ruido, no ayuda.
  useEffect(() => {
    if (running && sonando) {
      audio.detenerTodo();
      setSonando(false);
    }
  }, [running, sonando, audio]);

  useEffect(
    () => () => {
      if (finDeEscucha.current !== null) clearTimeout(finDeEscucha.current);
    },
    [],
  );

  const accompanimentIds = useMemo(
    () => new Set(engine.accompaniment.map((note) => note.id)),
    [engine.accompaniment],
  );

  const handleNoteOn = useCallback(
    (note: Parameters<typeof noteOn>[0]) => {
      noteOn(note);
      setHeld((prev) => (prev.includes(note.midi) ? prev : [...prev, note.midi]));
      // La nota del teclado en pantalla suena; la del MIDI o el micro no, porque
      // el piano del alumno ya ha sonado y doblarla produce un eco.
      if (note.source === "touch") audio.playNote(note.midi, 0, 1.0, note.velocity);
    },
    [audio, noteOn],
  );

  const handleNoteOff = useCallback(
    (midi: Midi) => {
      noteOff(midi);
      setHeld((prev) => prev.filter((m) => m !== midi));
    },
    [noteOff],
  );

  const input = useNoteInput({
    onNoteOn: handleNoteOn,
    onNoteOff: handleNoteOff,
    // Las dos conversiones las da el propio motor, porque es el quien sabe
    // cuando empezo la sesion. Web MIDI fecha con `performance.now()`, el mismo
    // origen que usa el motor para contar, asi que basta restarle su arranque.
    toSessionSec: engine.toSessionSec,
    nowSessionSec: engine.sessionNow,
    enableMidi: true,
    enableMicrophone: useMic,
    a4,
  });

  // El teclado nunca baja de cuatro octavas aunque la pieza quepa en una.
  // Un trozo de teclado no se reconoce como un piano: sin suficientes octavas
  // a la vista no hay forma de saber en que parte del instrumento se esta
  // mirando, y las teclas salen tan anchas que la pantalla parece un juguete.
  const [lowest, highest] = useMemo<[Midi, Midi]>(() => {
    let lo = Math.max(PIANO_LOWEST_MIDI, song.lowestMidi - RANGE_PADDING);
    let hi = Math.min(PIANO_HIGHEST_MIDI, song.highestMidi + RANGE_PADDING);
    while (hi - lo < ALCANCE_MINIMO) {
      // Se reparte a los dos lados para que la pieza quede centrada; cuando un
      // extremo topa con el final del piano, el otro se lleva todo el resto.
      if (lo > PIANO_LOWEST_MIDI) lo -= 1;
      else if (hi < PIANO_HIGHEST_MIDI) hi += 1;
      else break;
      if (hi - lo >= ALCANCE_MINIMO) break;
      if (hi < PIANO_HIGHEST_MIDI) hi += 1;
      else if (lo > PIANO_LOWEST_MIDI) lo -= 1;
      else break;
    }
    return [lo, hi];
  }, [song.lowestMidi, song.highestMidi]);

  // Mirar mas adelante cuando la cancion va mas despacio mantiene constante la
  // cantidad de *musica* a la vista, no la de segundos: a 0,25x, cuatro segundos
  // de reloj son un solo compas y la pantalla se queda vacia.
  const lookaheadSec = 4 / Math.max(0.25, speed);

  const currentSection = useMemo(() => {
    const time = state.songTimeSec;
    return song.sections.find((s) => time >= s.startSec && time < s.endSec) ?? null;
  }, [song.sections, state.songTimeSec]);

  const currentChord = useMemo(() => {
    if (!showChords || state.currentEventIndex === null) return null;
    return song.events[state.currentEventIndex]?.chordLabel ?? null;
  }, [showChords, song.events, state.currentEventIndex]);

  return (
    <div className="player">
      <header className="player-header">
        <button type="button" className="ghost" onClick={props.onBack}>
          ← Biblioteca
        </button>
        <div className="player-title">
          <h1>{song.meta.title}</h1>
          <p>
            {song.meta.artist ? `${song.meta.artist} · ` : ""}
            {Math.round(song.tempoBpm)} bpm · {song.timeSignature[0]}/{song.timeSignature[1]}
            {currentSection ? ` · ${currentSection.label}` : ""}
            {currentChord ? ` · ${currentChord}` : ""}
          </p>
          {/*
            Al importar buscando por nombre, la grabacion la eligio el
            descargador quedandose con el primer resultado. Se ensena cual fue
            para que, si la partitura no se parece a lo que uno esperaba, se vea
            el motivo en vez de quedar la duda.
          */}
          {song.meta.source.resolvedTitle ? (
            <p className="player-origen">de «{song.meta.source.resolvedTitle}»</p>
          ) : null}
        </div>
        <div className="player-actions">
          <div className="segmented" role="group" aria-label="Dificultad">
            {([
              [Difficulty.Easy, "Facil"],
              [Difficulty.Intermediate, "Media"],
              [Difficulty.Original, "Original"],
            ] as const).map(([nivel, texto]) => (
              <button
                key={nivel}
                type="button"
                className={difficulty === nivel ? "seg seg-on" : "seg"}
                aria-pressed={difficulty === nivel}
                onClick={() => setDifficulty(nivel)}
              >
                {texto}
              </button>
            ))}
          </div>
          <button type="button" className={sonando ? "ghost on" : "ghost"} onClick={escuchar}>
            {sonando ? "Parar" : "Escuchar"}
          </button>
          <button type="button" className={useMic ? "ghost on" : "ghost"} onClick={() => setUseMic((v) => !v)}>
            {useMic ? "Micro activo" : "Usar micro"}
          </button>
          <button type="button" className="ghost" onClick={props.onCalibrate}>
            Calibrar
          </button>
          <button type="button" onClick={running ? pause : start}>
            {running ? "Pausa" : state.finished ? "Terminado" : "Tocar"}
          </button>
          <button type="button" className="ghost" onClick={restart}>
            Reiniciar
          </button>
          <button
            type="button"
            className={ajustesAbiertos ? "ghost on" : "ghost"}
            aria-expanded={ajustesAbiertos}
            onClick={() => setAjustesAbiertos((v) => !v)}
          >
            Ajustes
          </button>
        </div>
      </header>

      {input.status.midiError && input.status.midiSupported && !useMic ? (
        <p className="notice">
          {/* El navegador ya termina su mensaje en punto unas veces y otras no,
              asi que se normaliza en vez de encadenar dos. */}
          {input.status.midiError.replace(/\.*$/, "")}. Puedes tocar con el
          teclado de pantalla o activar el microfono.
        </p>
      ) : null}
      {input.status.midiDevices.length > 0 ? (
        <p className="notice notice-ok">
          Teclado conectado: {input.status.midiDevices.join(", ")}
        </p>
      ) : null}
      {input.status.micError ? <p className="notice">{input.status.micError}</p> : null}
      <AvisoDeMicrofono
        activo={input.status.micActive && !input.status.micError}
        nivel={input.status.micLevel}
      />

      <main className="player-stage">
        <PianoRoll
          song={song}
          state={state}
          songTimeRef={songTimeRef}
          lowest={lowest}
          highest={highest}
          lookaheadSec={lookaheadSec}
          accompanimentIds={accompanimentIds}
          showFingers={showFingers}
          showNoteNames={showNoteNames}
        />
        {engine.countInBeatsLeft > 0 ? (
          <div className="count-in" role="status" aria-live="polite">
            <span>{engine.countInBeatsLeft}</span>
            <p>Preparado…</p>
          </div>
        ) : null}
        <Keyboard
          lowest={lowest}
          highest={highest}
          pending={state.pendingMidis}
          satisfied={state.satisfiedMidis}
          held={held}
          keyRoot={song.keyRoot}
          keyIsMinor={song.keyIsMinor}
          showNoteNames={nombresEnTeclado}
          onPress={input.playTouch}
          onRelease={input.releaseTouch}
        />
        <div className="player-marcador">
          <Hud state={state} />
        </div>

        {/* Las vueltas, arriba y en el centro: es el dato que dice cuanto
            queda de esta parte, y mirarlo no debe costar salir de las notas.
            En la cancion entera no hay vueltas que contar, asi que no sale. */}
        {sectionIndex !== null ? (
          <div className="player-vueltas" role="status" aria-live="polite">
            <span className="vueltas-barras" aria-hidden="true">
              {Array.from({ length: repetitions }, (_, i) => (
                <span
                  key={i}
                  className={i < state.repetitionsDone ? "vuelta vuelta-on" : "vuelta"}
                />
              ))}
            </span>
            <span className="vueltas-cifra">
              {state.repetitionsDone} / {repetitions}
            </span>
          </div>
        ) : null}

        {/* Que mano toca, antes de empezar. En el original es lo primero que
            aparece al entrar en una parte, y con razon: el alumno mira la
            pantalla llena de notas de dos colores sin saber cuales son suyas.
            No intercepta el raton: es un cartel, no un dialogo. */}
        {!running && !state.finished && state.repetitionsDone === 0 && state.stats.notesHit === 0 ? (
          <div className="player-mano">
            <strong>{ETIQUETA_DE_MANO[handFilter]}</strong>
            <span>Pulsa «Tocar» cuando estes listo</span>
          </div>
        ) : null}

        {/* Al terminar la tanda, el camino evidente es la parte siguiente, no
            volver a un menu: aprender una pieza es encadenar partes. */}
        {state.finished && sectionIndex !== null ? (
          <div className="player-hecho" role="status">
            <h2>Parte aprendida</h2>
            <p>
              {repetitions} vueltas a los compases{" "}
              {song.sections[sectionIndex]?.startMeasure}–
              {song.sections[sectionIndex]?.endMeasure}.
            </p>
            <div className="player-hecho-botones">
              {siguienteParte !== null ? (
                <button type="button" onClick={() => irA(siguienteParte)}>
                  Parte {siguienteParte + 1}
                </button>
              ) : (
                <button type="button" onClick={() => irA(null)}>
                  Tocarla entera
                </button>
              )}
              <button type="button" className="ghost" onClick={restart}>
                Otra vez
              </button>
              <button type="button" className="ghost" onClick={props.onBack}>
                Ver las partes
              </button>
            </div>
          </div>
        ) : null}
        {ajustesAbiertos ? (
        <aside className="player-side">
        <Controls
          mode={mode}
          handFilter={handFilter}
          difficulty={difficulty}
          speed={speed}
          loop={loop}
          sectionIndex={sectionIndex}
          sections={song.sections}
          showFingers={showFingers}
          showNoteNames={showNoteNames}
          nombresEnTeclado={nombresEnTeclado}
          showChords={showChords}
          onChange={(patch) => {
            if (patch.mode !== undefined) setMode(patch.mode);
            if (patch.handFilter !== undefined) setHandFilter(patch.handFilter);
            if (patch.difficulty !== undefined) setDifficulty(patch.difficulty);
            if (patch.speed !== undefined) setSpeed(patch.speed);
            if (patch.loop !== undefined) setLoop(patch.loop);
            if (patch.sectionIndex !== undefined) setSectionIndex(patch.sectionIndex);
          }}
          onToggleView={(patch) => {
            if (patch.showFingers !== undefined) setShowFingers(patch.showFingers);
            if (patch.showNoteNames !== undefined) setShowNoteNames(patch.showNoteNames);
            if (patch.nombresEnTeclado !== undefined) setNombresEnTeclado(patch.nombresEnTeclado);
            if (patch.showChords !== undefined) setShowChords(patch.showChords);
          }}
        />
        </aside>
        ) : null}
      </main>
    </div>
  );
}
