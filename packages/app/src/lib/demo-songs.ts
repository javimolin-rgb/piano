/**
 * Biblioteca publica de ejemplo.
 *
 * La app real arranca con una "Public Library" de canciones ya transcritas, para
 * que alguien que acaba de instalarla pueda tocar algo antes de importar nada.
 * Aqui se reproduce esa idea con tres piezas escritas a mano, y cumple ademas un
 * segundo papel: deja ejercitar el recorrido completo -- separacion de manos,
 * digitacion, troceado en secciones, modo espera -- sin depender del servicio de
 * transcripcion ni de una conexion.
 *
 * Las notas se escriben en pulsos y se convierten a segundos con el tempo, que
 * es como se piensa la musica; convertir a mano habria llenado esto de numeros
 * con decimales imposibles de revisar.
 */

import {
  buildSong,
  SourceKind,
  type Song,
  type RawNote,
  type TranscriptionResult,
} from "@anything-piano/core";

/** Una nota escrita en pulsos: altura, pulso de inicio, duracion en pulsos. */
type Written = [midi: number, beat: number, beats: number, velocity?: number];

interface DemoPiece {
  id: string;
  title: string;
  artist: string;
  tempoBpm: number;
  timeSignature: [number, number];
  keyRoot: number;
  keyIsMinor: boolean;
  notes: Written[];
}

/** Himno de la alegria: melodia y bajo, la pieza con la que todo el mundo empieza. */
const ODE_TO_JOY: DemoPiece = {
  id: "ode-to-joy",
  title: "Himno de la alegria",
  artist: "Beethoven",
  tempoBpm: 100,
  timeSignature: [4, 4],
  keyRoot: 0,
  keyIsMinor: false,
  notes: [
    // Melodia (mano derecha).
    ...([
      [64, 0, 1], [64, 1, 1], [65, 2, 1], [67, 3, 1],
      [67, 4, 1], [65, 5, 1], [64, 6, 1], [62, 7, 1],
      [60, 8, 1], [60, 9, 1], [62, 10, 1], [64, 11, 1],
      [64, 12, 1.5], [62, 13.5, 0.5], [62, 14, 2],
      [64, 16, 1], [64, 17, 1], [65, 18, 1], [67, 19, 1],
      [67, 20, 1], [65, 21, 1], [64, 22, 1], [62, 23, 1],
      [60, 24, 1], [60, 25, 1], [62, 26, 1], [64, 27, 1],
      [62, 28, 1.5], [60, 29.5, 0.5], [60, 30, 2],
    ] as Written[]),
    // Acompanamiento (mano izquierda): fundamental y quinta por compas.
    ...([
      [48, 0, 2], [55, 2, 2], [48, 4, 2], [55, 6, 2],
      [48, 8, 2], [53, 10, 2], [48, 12, 2], [55, 14, 2],
      [48, 16, 2], [55, 18, 2], [48, 20, 2], [55, 22, 2],
      [48, 24, 2], [53, 26, 2], [55, 28, 2], [48, 30, 2],
    ] as Written[]).map(([m, b, d]) => [m, b, d, 68] as Written),
  ],
};

/** Para Elisa: el comienzo, con su alternancia de semitonos. */
const FUR_ELISE: DemoPiece = {
  id: "fur-elise",
  title: "Para Elisa",
  artist: "Beethoven",
  tempoBpm: 72,
  timeSignature: [3, 8],
  keyRoot: 9,
  keyIsMinor: true,
  notes: [
    ...([
      [76, 0, 0.5], [75, 0.5, 0.5], [76, 1, 0.5], [75, 1.5, 0.5],
      [76, 2, 0.5], [71, 2.5, 0.5], [74, 3, 0.5], [72, 3.5, 0.5],
      [69, 4, 1],
      [60, 5, 0.5], [64, 5.5, 0.5], [69, 6, 0.5],
      [71, 7, 1],
      [64, 8, 0.5], [68, 8.5, 0.5], [71, 9, 0.5],
      [72, 10, 1],
      [64, 11, 0.5], [76, 11.5, 0.5],
      [75, 12, 0.5], [76, 12.5, 0.5], [75, 13, 0.5], [76, 13.5, 0.5],
      [75, 14, 0.5], [71, 14.5, 0.5], [74, 15, 0.5], [72, 15.5, 0.5],
      [69, 16, 1],
    ] as Written[]),
    // Bajo arpegiado de la mano izquierda.
    ...([
      [45, 5, 0.5], [57, 6, 0.5],
      [40, 8, 0.5], [52, 9, 0.5],
      [45, 11, 0.5],
      [45, 16, 1],
    ] as Written[]).map(([m, b, d]) => [m, b, d, 64] as Written),
  ],
};

/**
 * Estudio de escalas: la pieza que mas trabajo da a la digitacion.
 *
 * Esta aqui a proposito: dos octavas en contrario obligan al paso del pulgar en
 * las dos manos a la vez, que es el caso donde la regla 12 de Parncutt (el paso
 * del pulgar) decide la digitacion.
 */
const SCALE_STUDY: DemoPiece = {
  id: "scale-study",
  title: "Estudio de escalas en Do",
  artist: "Ejercicio",
  tempoBpm: 84,
  timeSignature: [4, 4],
  keyRoot: 0,
  keyIsMinor: false,
  notes: (() => {
    const up = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83, 84];
    const written: Written[] = [];
    up.forEach((midi, i) => written.push([midi, i * 0.5, 0.5]));
    [...up].reverse().forEach((midi, i) => written.push([midi, (up.length + i) * 0.5, 0.5]));
    // Mano izquierda, en movimiento contrario.
    const down = [48, 46, 44, 43, 41, 39, 37, 36, 34, 32, 31, 29, 28, 26, 24];
    down.forEach((midi, i) => written.push([midi, i * 0.5, 0.5, 70]));
    [...down].reverse().forEach((midi, i) =>
      written.push([midi, (down.length + i) * 0.5, 0.5, 70]),
    );
    return written;
  })(),
};

const PIECES = [ODE_TO_JOY, FUR_ELISE, SCALE_STUDY];

function toTranscription(piece: DemoPiece): TranscriptionResult {
  const secPerBeat = 60 / piece.tempoBpm;
  const notes: RawNote[] = piece.notes
    .map(([midi, beat, beats, velocity]) => ({
      midi,
      onsetSec: beat * secPerBeat,
      // Se deja un hueco corto entre notas consecutivas de la misma altura para
      // que se oiga el repique: sin el, dos negras iguales suenan como una
      // blanca y el emparejador no puede distinguirlas.
      offsetSec: (beat + beats) * secPerBeat - Math.min(0.04, beats * secPerBeat * 0.15),
      velocity: velocity ?? 96,
      confidence: 1,
    }))
    .sort((a, b) => a.onsetSec - b.onsetSec || a.midi - b.midi);

  return {
    notes,
    tempoBpm: piece.tempoBpm,
    timeSignature: piece.timeSignature,
    downbeatOffsetSec: 0,
    keyRoot: piece.keyRoot,
    keyIsMinor: piece.keyIsMinor,
    sustainPedal: [],
    model: "biblioteca-publica",
  };
}

/** Construye las canciones de ejemplo pasandolas por el mismo recorrido real. */
export function loadDemoSongs(): Song[] {
  return PIECES.map((piece) =>
    buildSong(toTranscription(piece), {
      id: piece.id,
      title: piece.title,
      artist: piece.artist,
      source: { kind: SourceKind.PublicLibrary, reference: piece.id },
      createdAt: new Date(0).toISOString(),
    }),
  );
}
