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

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Difficulty,
  HandFilter,
  PracticeMode,
  PIANO_HIGHEST_MIDI,
  PIANO_LOWEST_MIDI,
  type Midi,
  type Song,
} from "@anything-piano/core";
import { Controls } from "../components/Controls";
import { Hud } from "../components/Hud";
import { Keyboard } from "../components/Keyboard";
import { PianoRoll } from "../components/PianoRoll";
import { usePracticeEngine } from "../hooks/usePracticeEngine";
import { useNoteInput } from "../hooks/useNoteInput";
import type { AudioEngine } from "../lib/audio-engine";

export interface PlayerScreenProps {
  song: Song;
  audio: AudioEngine;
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

export function PlayerScreen(props: PlayerScreenProps) {
  const { song, audio, inputLatencyMs, a4 } = props;

  // Los ajustes empiezan cerrados: quien abre una cancion quiere tocarla, no
  // configurarla, y los valores por defecto ya sirven para empezar.
  const [ajustesAbiertos, setAjustesAbiertos] = useState(false);
  const [mode, setMode] = useState(PracticeMode.Wait);
  const [handFilter, setHandFilter] = useState(HandFilter.Both);
  const [difficulty, setDifficulty] = useState(Difficulty.Easy);
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(false);
  const [sectionIndex, setSectionIndex] = useState<number | null>(null);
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
      matcher: { inputLatencyMs },
    },
    audio,
  );

  const { state, songTimeRef, running, start, pause, restart, noteOn, noteOff, setOptions } = engine;

  // Los cambios de opcion van al motor en caliente: crear un motor nuevo
  // perderia la puntuacion y devolveria el cursor al principio, y quien baja la
  // velocidad en mitad de un pasaje quiere seguir donde estaba.
  useEffect(() => {
    setOptions({ mode, handFilter, difficulty, speed, loop, sectionIndex });
  }, [mode, handFilter, difficulty, speed, loop, sectionIndex, setOptions]);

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
