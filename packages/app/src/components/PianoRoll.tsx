/**
 * Piano roll de notas que caen.
 *
 * Es la vista principal de la app. Las notas bajan hacia la linea de ataque, que
 * esta justo encima del teclado, y cada nota cae por el carril de su tecla: la
 * nota del Fa# aterriza sobre la tecla del Fa#. Esa correspondencia la garantiza
 * `keyboard-geometry`, que es el mismo modulo que usa el teclado.
 *
 * Por que canvas y no DOM
 * -----------------------
 * Un pasaje denso tiene cientos de notas a la vista. Con un `div` por nota, el
 * navegador recalcula estilo y disposicion de cientos de elementos en cada
 * fotograma, y a 60 fps no llega. En canvas se dibujan todas con un bucle y unas
 * decenas de llamadas de relleno.
 *
 * El bucle de dibujo es suyo
 * --------------------------
 * El componente no se re-renderiza para moverse: lee `songTimeRef` en su propio
 * `requestAnimationFrame`. Si el cursor pasara por el estado de React, mover las
 * notas costaria un render de la pantalla entera por fotograma.
 */

import { useEffect, useRef } from "react";
import {
  Hand,
  NoteJudgement,
  type Midi,
  type PracticeState,
  type ScoreNote,
  type Song,
} from "@anything-piano/core";
import { keyCenter, layoutKeyboard, type KeyboardLayout } from "../lib/keyboard-geometry";

export interface PianoRollProps {
  song: Song;
  state: PracticeState;
  songTimeRef: React.MutableRefObject<number>;
  /** Rango de teclas dibujado; debe coincidir con el del teclado. */
  lowest: Midi;
  highest: Midi;
  /** Segundos de musica visibles de arriba a abajo. */
  lookaheadSec: number;
  /** Notas que toca la app, que se pintan apagadas. */
  accompanimentIds: ReadonlySet<number>;
  showFingers: boolean;
  showNoteNames: boolean;
}

const COLORS = {
  background: "#0b0d14",
  grid: "#171b28",
  gridBeat: "#222840",
  hitLine: "#49d0b0",
  rightHand: "#4aa3ff",
  leftHand: "#ff9f4a",
  accompaniment: "#2a3350",
  hit: "#49d0b0",
  missed: "#ff5470",
  pending: "#ffd166",
  text: "#eaf0ff",
} as const;

export function PianoRoll(props: PianoRollProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Las props se leen desde el bucle a traves de una referencia: el bucle vive
  // fuera del ciclo de render y capturarlas lo dejaria con valores viejos.
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    let frame = 0;
    let layout: KeyboardLayout | null = null;
    let layoutKey = "";

    const draw = () => {
      const {
        song,
        state,
        songTimeRef,
        lowest,
        highest,
        lookaheadSec,
        accompanimentIds,
        showFingers,
        showNoteNames,
      } = propsRef.current;

      // El lienzo se dimensiona en pixeles reales y no en CSS: en una pantalla
      // de alta densidad, dibujar en pixeles CSS deja los bordes borrosos.
      const ratio = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);

      const nextKey = `${lowest}:${highest}`;
      if (layout === null || layoutKey !== nextKey) {
        layout = layoutKeyboard(lowest, highest);
        layoutKey = nextKey;
      }

      const songTime = songTimeRef.current;
      const hitY = height - 2;
      const pixelsPerSec = hitY / Math.max(0.2, lookaheadSec);

      context.fillStyle = COLORS.background;
      context.fillRect(0, 0, width, height);

      drawGrid(context, song, songTime, lookaheadSec, width, hitY, pixelsPerSec);
      drawLanes(context, layout, width, height);

      // Ventana de notas visibles. Se recorre la lista entera porque esta
      // ordenada por inicio y un corte binario complicaria mas de lo que ahorra
      // a estas escalas; si una pieza larga lo pidiera, aqui iria el indice.
      const from = songTime - 0.3;
      const until = songTime + lookaheadSec;

      for (const note of song.notes) {
        if (note.endSec < from || note.startSec > until) continue;

        const top = hitY - (note.endSec - songTime) * pixelsPerSec;
        const bottom = hitY - (note.startSec - songTime) * pixelsPerSec;
        const centerX = keyCenter(layout, note.midi) * width;
        const laneWidth = Math.max(6, layout.whiteWidth * width * 0.78);
        const x = centerX - laneWidth / 2;
        const noteHeight = Math.max(4, bottom - top);

        context.fillStyle = colorFor(note, state, accompanimentIds);
        roundedRect(context, x, top, laneWidth, noteHeight, Math.min(5, laneWidth / 3));
        context.fill();

        // El numero de dedo y el nombre solo caben si la nota es alta y ancha;
        // dibujarlos siempre llenaria los pasajes rapidos de texto ilegible.
        if (noteHeight > 16 && laneWidth > 16) {
          context.fillStyle = COLORS.text;
          context.font = `${Math.min(12, laneWidth * 0.6)}px system-ui, sans-serif`;
          context.textAlign = "center";
          if (showFingers) {
            context.fillText(String(note.finger), centerX, top + noteHeight / 2 + 4);
          } else if (showNoteNames) {
            context.fillText(note.noteName, centerX, top + noteHeight / 2 + 4);
          }
        }
      }

      // Linea de ataque. Se pinta despues de las notas para que quede encima, y
      // cambia de color cuando el motor espera: es la senal de "te toca".
      context.fillStyle = state.isWaiting ? COLORS.pending : COLORS.hitLine;
      context.fillRect(0, hitY - 2, width, 3);
      if (state.isWaiting) {
        const glow = context.createLinearGradient(0, hitY - 40, 0, hitY);
        glow.addColorStop(0, "rgba(255, 209, 102, 0)");
        glow.addColorStop(1, "rgba(255, 209, 102, 0.22)");
        context.fillStyle = glow;
        context.fillRect(0, hitY - 40, width, 40);
      }

      frame = requestAnimationFrame(draw);
    };

    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);

  return <canvas className="piano-roll" ref={canvasRef} />;
}

function colorFor(
  note: ScoreNote,
  state: PracticeState,
  accompanimentIds: ReadonlySet<number>,
): string {
  if (accompanimentIds.has(note.id)) return COLORS.accompaniment;
  const judgement = state.judgements.get(note.id);
  if (judgement === NoteJudgement.Hit) return COLORS.hit;
  if (judgement === NoteJudgement.Missed || judgement === NoteJudgement.Late) return COLORS.missed;
  if (state.pendingMidis.includes(note.midi) && note.eventIndex === state.currentEventIndex) {
    return COLORS.pending;
  }
  return note.hand === Hand.Left ? COLORS.leftHand : COLORS.rightHand;
}

/** Rejilla de pulsos y compases, que es lo que da sensacion de ritmo. */
function drawGrid(
  context: CanvasRenderingContext2D,
  song: Song,
  songTime: number,
  lookaheadSec: number,
  width: number,
  hitY: number,
  pixelsPerSec: number,
): void {
  const secPerBeat = 60 / song.tempoBpm;
  const beatsPerBar = song.timeSignature[0];
  const firstBeat = Math.floor(songTime / secPerBeat);
  const lastBeat = Math.ceil((songTime + lookaheadSec) / secPerBeat);

  for (let beat = firstBeat; beat <= lastBeat; beat += 1) {
    const y = hitY - (beat * secPerBeat - songTime) * pixelsPerSec;
    if (y < 0 || y > hitY) continue;
    const isBarline = ((beat % beatsPerBar) + beatsPerBar) % beatsPerBar === 0;
    context.fillStyle = isBarline ? COLORS.gridBeat : COLORS.grid;
    context.fillRect(0, y, width, isBarline ? 2 : 1);
  }
}

/** Sombreado tenue de los carriles de tecla negra, para orientarse. */
function drawLanes(
  context: CanvasRenderingContext2D,
  layout: KeyboardLayout,
  width: number,
  height: number,
): void {
  context.fillStyle = "rgba(255,255,255,0.022)";
  for (const key of layout.keys) {
    if (!key.black) continue;
    context.fillRect(key.x * width, 0, key.width * width, height);
  }
}

function roundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}
