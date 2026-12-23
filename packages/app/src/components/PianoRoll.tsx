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

/**
 * Las dos manos se distinguen por **claridad**, no por tono.
 *
 * La derecha lleva la melodia y va en verde azulado encendido; la izquierda,
 * que acompana, en azul oscuro. Que la que importa sea la mas luminosa deja
 * leer la melodia de un vistazo aunque las dos esten sonando, y funciona
 * tambien para quien no distingue el verde del rojo, porque la diferencia no
 * esta en el tono sino en el brillo.
 */
const COLORS = {
  background: "#05070a",
  grid: "#11161f",
  gridBeat: "#1c2534",
  hitLine: "#2fe3c3",
  rightHand: "#23c9a7",
  rightHandTop: "#6df0d4",
  leftHand: "#1b4a6b",
  leftHandTop: "#2d6f99",
  accompaniment: "#16202c",
  accompanimentTop: "#1d2b3a",
  hit: "#2fe3c3",
  hitTop: "#8df5e2",
  missed: "#ff5470",
  missedTop: "#ff8da1",
  pending: "#ffd166",
  pendingTop: "#ffe6a8",
  text: "#ffffff",
  noteName: "#8f9bb0",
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

      // Las etiquetas se apuntan aqui y se pintan al final, en una segunda
      // pasada: dibujarlas segun van saliendo las deja debajo de las notas que
      // se pinten despues, y media etiqueta tapada es peor que ninguna.
      const etiquetas: {
        x: number; y: number; texto: string; tam: number; midi: number; id: number;
      }[] = [];
      const ocupacion: { midi: number; top: number; bottom: number; id: number }[] = [];

      for (const note of song.notes) {
        if (note.endSec < from || note.startSec > until) continue;

        const top = hitY - (note.endSec - songTime) * pixelsPerSec;
        const bottom = hitY - (note.startSec - songTime) * pixelsPerSec;
        const centerX = keyCenter(layout, note.midi) * width;
        const laneWidth = Math.max(6, layout.whiteWidth * width * 0.78);
        const x = centerX - laneWidth / 2;
        const noteHeight = Math.max(4, bottom - top);

        // Degradado de arriba abajo: la cola, arriba, es la parte clara, y la
        // cabeza -- el extremo que cruza la linea -- la saturada. Asi la barra
        // se lee como un objeto con volumen en vez de como una mancha plana, y
        // el numero de dedo, que va en blanco sobre la cabeza, cae sobre la
        // zona oscura y se lee.
        const [base, claro] = colorsFor(note, state, accompanimentIds);
        const degradado = context.createLinearGradient(0, top, 0, bottom);
        degradado.addColorStop(0, claro);
        degradado.addColorStop(1, base);
        context.fillStyle = degradado;
        roundedRect(context, x, top, laneWidth, noteHeight, Math.min(6, laneWidth / 3));
        context.fill();

        // El dedo va **dentro** de la cabeza y el nombre **debajo** de la nota,
        // no uno u otro en el centro: son dos datos distintos y el pianista
        // mira uno u otro segun lo que este aprendiendo. Juntarlos en el mismo
        // sitio obligaba a elegir.
        const cabeza = bottom;
        if (showFingers && noteHeight > 14 && laneWidth > 14) {
          const r = Math.min(laneWidth * 0.42, 13);
          context.fillStyle = "rgba(4, 8, 12, 0.55)";
          roundedRect(context, centerX - r, cabeza - r * 2 - 2, r * 2, r * 2, r * 0.5);
          context.fill();
          context.fillStyle = COLORS.text;
          context.font = `700 ${Math.round(r * 1.45)}px system-ui, sans-serif`;
          context.textAlign = "center";
          context.textBaseline = "middle";
          context.fillText(String(note.finger), centerX, cabeza - r - 2);
          context.textBaseline = "alphabetic";
        }
        ocupacion.push({ midi: note.midi, top, bottom, id: note.id });
        if (showNoteNames) {
          // Debajo de la cabeza, fuera de la nota. Si no cabe por abajo porque
          // la nota ya esta sobre la linea, no se dibuja: taparia el teclado.
          const y = cabeza + 18;
          if (y < hitY) {
            etiquetas.push({
              x: centerX,
              y,
              texto: note.noteName,
              tam: Math.min(15, Math.max(11, laneWidth * 0.55)),
              midi: note.midi,
              id: note.id,
            });
          }
        }
      }

      // Segunda pasada de etiquetas. Se descarta la que caeria *encima* de
      // otra nota de la misma tecla -- no basta con mirar donde empieza esa
      // nota: cuando dos notas seguidas casi se tocan, el hueco es menor que
      // el alto del texto y el nombre acaba dentro de la siguiente, leyendose
      // como si fuera suyo. La comprobacion es de solape de intervalos.
      context.textAlign = "center";
      for (const e of etiquetas) {
        const arriba = e.y - e.tam;
        const abajo = e.y + 4;
        const tapada = ocupacion.some(
          (o) => o.id !== e.id && o.midi === e.midi && o.top < abajo && o.bottom > arriba,
        );
        if (tapada) continue;
        context.font = `${e.tam}px system-ui, sans-serif`;
        context.fillStyle = COLORS.noteName;
        context.fillText(e.texto, e.x, e.y);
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

/** Color base y color claro de una nota: la pareja que forma su degradado. */
function colorsFor(
  note: ScoreNote,
  state: PracticeState,
  accompanimentIds: ReadonlySet<number>,
): readonly [base: string, claro: string] {
  if (accompanimentIds.has(note.id)) return [COLORS.accompaniment, COLORS.accompanimentTop];
  const judgement = state.judgements.get(note.id);
  if (judgement === NoteJudgement.Hit) return [COLORS.hit, COLORS.hitTop];
  if (judgement === NoteJudgement.Missed || judgement === NoteJudgement.Late) {
    return [COLORS.missed, COLORS.missedTop];
  }
  if (state.pendingMidis.includes(note.midi) && note.eventIndex === state.currentEventIndex) {
    return [COLORS.pending, COLORS.pendingTop];
  }
  return note.hand === Hand.Left
    ? [COLORS.leftHand, COLORS.leftHandTop]
    : [COLORS.rightHand, COLORS.rightHandTop];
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
