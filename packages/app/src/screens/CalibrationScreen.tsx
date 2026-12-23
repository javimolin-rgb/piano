/**
 * Calibracion del micro: latencia y afinacion.
 *
 * Las dos cosas que miden aqui son las que deciden si tocar con microfono se
 * siente bien o se siente roto, y ninguna se puede adivinar.
 *
 * Latencia
 * --------
 * Entre que la cuerda suena y el detector dice "ha sonado un Do" pasa un tiempo
 * fijo: lo que tarda el audio en entrar, mas media ventana de analisis, mas el
 * retardo de ataque. En este detector rondan los 83 ms, pero el camino del
 * navegador y del sistema añade lo suyo, y varia de un equipo a otro. Si no se
 * compensa, el alumno toca a tiempo y la app le dice que llega tarde.
 *
 * Se mide con un metronomo: suenan diez clics, el alumno toca con ellos, y se
 * compara cuando sono cada clic con cuando se detecto cada nota. La mediana de
 * esas diferencias es la latencia, y la mediana -- no la media -- porque basta
 * un golpe despistado para arruinar un promedio.
 *
 * Afinacion
 * ---------
 * Un piano acustico rara vez esta a 440 Hz exactos, y ademas se afina *estirado*:
 * los agudos van un poco altos y los graves un poco bajos a proposito. Si la app
 * da por supuesto 440, las notas de los extremos caen a medio camino entre dos
 * teclas. Midiendo la referencia real se corrige de una vez.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { InputSource, type PlayedNote } from "@anything-piano/core";
import { estimateLatency, estimateTuning } from "@anything-piano/dsp";
import { useNoteInput } from "../hooks/useNoteInput";
import type { AudioEngine } from "../lib/audio-engine";

export interface CalibrationScreenProps {
  audio: AudioEngine;
  inputLatencyMs: number;
  a4: number;
  onApply: (next: { inputLatencyMs: number; a4: number }) => void;
  onBack: () => void;
}

/** Clics del metronomo. Diez da margen para descartar los primeros titubeos. */
const CLICK_COUNT = 10;
const CLICK_PERIOD_SEC = 1.0;

export function CalibrationScreen(props: CalibrationScreenProps) {
  const { audio } = props;
  const [phase, setPhase] = useState<"idle" | "running" | "done">("idle");
  const [latencyMs, setLatencyMs] = useState(props.inputLatencyMs);
  const [jitterMs, setJitterMs] = useState(0);
  const [reliable, setReliable] = useState(false);
  const [a4Hz, setA4Hz] = useState(props.a4);
  const [tuningReliable, setTuningReliable] = useState(false);
  const [heard, setHeard] = useState(0);

  const clickTimes = useRef<number[]>([]);
  const detections = useRef<number[]>([]);
  const centsOffsets = useRef<number[]>([]);

  const handleNoteOn = useCallback((note: PlayedNote) => {
    if (note.source !== InputSource.Microphone) return;
    detections.current.push(note.timeSec);
    if (typeof note.centsOffset === "number") centsOffsets.current.push(note.centsOffset);
    setHeard(detections.current.length);
  }, []);

  const input = useNoteInput({
    onNoteOn: handleNoteOn,
    // La calibracion no usa el motor de practica, asi que aqui el reloj de
    // sesion es directamente el del navegador: lo unico que importa es que los
    // clics y las detecciones se midan con la misma regla, y los dos se fechan
    // con `performance.now()`.
    toSessionSec: (ms) => ms / 1000,
    nowSessionSec: () => performance.now() / 1000,
    enableMidi: false,
    enableMicrophone: phase === "running",
    a4: props.a4,
  });

  const run = useCallback(async () => {
    await audio.resume();
    clickTimes.current = [];
    detections.current = [];
    centsOffsets.current = [];
    setHeard(0);
    setPhase("running");

    // Los clics se programan todos de golpe contra el reloj de audio, y se anota
    // el mismo instante que se le pide al programador: comparar contra cuando
    // "creimos" dispararlo desde JavaScript introduciria el error del propio
    // `setTimeout`, que es justo del orden de lo que se quiere medir.
    const startAudio = audio.currentTime + 0.5;
    const startPerf = performance.now() / 1000 + 0.5;
    for (let i = 0; i < CLICK_COUNT; i += 1) {
      const when = startAudio + i * CLICK_PERIOD_SEC;
      audio.playClick(when, i % 4 === 0);
      clickTimes.current.push(startPerf + i * CLICK_PERIOD_SEC);
    }

    window.setTimeout(() => {
      const latency = estimateLatency(clickTimes.current, detections.current);
      const tuning = estimateTuning(centsOffsets.current);
      setLatencyMs(Math.round(latency.latencyMs));
      setJitterMs(Math.round(latency.jitterMs));
      setReliable(latency.reliable);
      if (tuning.reliable) setA4Hz(Number(tuning.a4Hz.toFixed(1)));
      setTuningReliable(tuning.reliable);
      setPhase("done");
    }, (CLICK_COUNT + 1) * CLICK_PERIOD_SEC * 1000);
  }, [audio]);

  useEffect(() => () => setPhase("idle"), []);

  return (
    <div className="calibration">
      <header className="import-header">
        <button type="button" className="ghost" onClick={props.onBack}>
          ← Volver
        </button>
        <h1>Calibrar el microfono</h1>
      </header>

      <section className="import-panel">
        <h2>Latencia</h2>
        <p>
          Sonaran {CLICK_COUNT} clics, uno por segundo. Toca <strong>una misma
          tecla</strong> a la vez que cada clic, sin adelantarte. Al terminar se
          calcula cuanto tarda la app en oirte.
        </p>
        <button type="button" onClick={() => void run()} disabled={phase === "running"}>
          {phase === "running" ? `Escuchando… (${heard} notas)` : "Empezar"}
        </button>

        {input.status.micError ? (
          <p className="notice notice-error">{input.status.micError}</p>
        ) : null}

        {phase === "running" ? (
          <div className="meter" aria-label="Nivel de entrada">
            <div className="meter-fill" style={{ width: `${Math.round(input.status.micLevel * 100)}%` }} />
          </div>
        ) : null}

        {phase === "done" ? (
          <div className="calibration-result">
            <p>
              Latencia medida: <strong>{latencyMs} ms</strong>{" "}
              <span className="hud-dim">(dispersion {jitterMs} ms)</span>
            </p>
            {!reliable ? (
              <p className="notice">
                Las medidas salen muy dispersas para fiarse. Suele pasar si el
                piano esta lejos del microfono o hay ruido en la sala. Puedes
                repetir, o ajustar el valor a mano mas abajo.
              </p>
            ) : null}
            <p>
              Afinacion: <strong>{a4Hz} Hz</strong>{" "}
              {tuningReliable ? null : (
                <span className="hud-dim">(pocas notas para medirla; se deja en {props.a4})</span>
              )}
            </p>
          </div>
        ) : null}
      </section>

      <section className="import-panel">
        <h2>Ajuste manual</h2>
        <label className="field">
          Latencia de entrada
          <input
            type="range"
            min={0}
            max={300}
            step={5}
            value={latencyMs}
            onChange={(event) => setLatencyMs(Number(event.target.value))}
          />
          <span>{latencyMs} ms</span>
        </label>
        <label className="field">
          Referencia de afinacion
          <input
            type="range"
            min={415}
            max={448}
            step={0.5}
            value={a4Hz}
            onChange={(event) => setA4Hz(Number(event.target.value))}
          />
          <span>{a4Hz} Hz</span>
        </label>
        <p className="control-help">
          La salida del navegador declara {Math.round(audio.outputLatencyMs)} ms
          de latencia, que ya va descontada del calculo.
        </p>
        <button type="button" onClick={() => props.onApply({ inputLatencyMs: latencyMs, a4: a4Hz })}>
          Guardar
        </button>
      </section>
    </div>
  );
}
