/**
 * Pipeline de musicalizacion: TranscriptionResult -> Song.
 *
 * Esta funcion es el centro del proyecto. Toma la nube de notas que devuelve el
 * modelo y produce la cancion lista para practicar, en este orden, que importa:
 *
 *   1. Limpieza      descartar notas por debajo del umbral de confianza, fuera
 *                    del piano o mas cortas que el minimo audible.
 *   2. Rejilla       estimar tempo y primer tiempo si no vienen dados, y
 *                    elegir la subdivision que mejor explica los ataques.
 *   3. Cuantizacion  ajustar ataques y duraciones de forma blanda.
 *   4. Eventos       agrupar ataques simultaneos; es la unidad del modo espera.
 *   5. Manos         Viterbi sobre los eventos (hands.ts).
 *   6. Digitacion    DP de Parncutt por mano (fingering-solver.ts).
 *   7. Secciones     troceado con DP (sections.ts).
 *   8. Arreglos      marcar que nota sobrevive en cada nivel (arrangement.ts).
 *
 * El orden no es negociable. La digitacion necesita las manos ya asignadas, y
 * las manos se asignan mejor sobre tiempos ya cuantizados, porque un acorde
 * cuyos ataques difieren 15 ms debe verse como un acorde y no como cuatro
 * eventos sucesivos.
 */

import { assignDifficultyLevels } from "./arrangement.js";
import { labelChord } from "./chords.js";
import { solveFingering, type FingeringEvent } from "./fingering-solver.js";
import { groupByOnset, separateHands, type HandSeparationOptions } from "./hands.js";
import { noteName } from "./pitch.js";
import {
  DEFAULT_QUANTIZE_OPTIONS,
  beatsToSeconds,
  estimateTempo,
  inferGrid,
  secondsToBeats,
  snapBeats,
  type QuantizeOptions,
} from "./quantize.js";
import { buildSections, type SectionOptions } from "./sections.js";
import {
  Difficulty,
  Hand,
  PIANO_HIGHEST_MIDI,
  PIANO_LOWEST_MIDI,
  type Beats,
  type Finger,
  type RawNote,
  type ScoreEvent,
  type ScoreNote,
  type Song,
  type SongMeta,
  type TranscriptionResult,
} from "./types.js";

export const PIPELINE_VERSION = "1.0.0";

export interface BuildSongOptions {
  /** Confianza minima del detector para conservar una nota. */
  minConfidence: number;
  /** Duracion minima en segundos. Por debajo, es casi seguro un artefacto. */
  minDurationSec: number;
  /** Si es true, se reestima el tempo aunque venga en el resultado. */
  reestimateTempo: boolean;
  quantize: Partial<QuantizeOptions>;
  hands: Partial<HandSeparationOptions>;
  sections: Partial<SectionOptions>;
  /** Nombres de nota en Do-Re-Mi o en C-D-E. */
  naming: "latin" | "english";
}

export const DEFAULT_BUILD_OPTIONS: BuildSongOptions = {
  minConfidence: 0.5,
  minDurationSec: 0.04,
  reestimateTempo: false,
  quantize: {},
  hands: {},
  sections: {},
  naming: "latin",
};

export function buildSong(
  transcription: TranscriptionResult,
  meta: SongMeta,
  options: Partial<BuildSongOptions> = {},
): Song {
  const o = { ...DEFAULT_BUILD_OPTIONS, ...options };

  // --- 1. Limpieza ----------------------------------------------------
  const cleaned = transcription.notes
    .filter(
      (n) =>
        n.confidence >= o.minConfidence &&
        n.midi >= PIANO_LOWEST_MIDI &&
        n.midi <= PIANO_HIGHEST_MIDI &&
        n.offsetSec - n.onsetSec >= o.minDurationSec,
    )
    .sort((a, b) => a.onsetSec - b.onsetSec || a.midi - b.midi);

  if (cleaned.length === 0) {
    return emptySong(meta, transcription);
  }

  const deduped = dedupeUnisons(cleaned);

  // --- 2. Rejilla -----------------------------------------------------
  const tempoInfo = o.reestimateTempo
    ? estimateTempo(deduped)
    : {
        tempoBpm: transcription.tempoBpm,
        downbeatOffsetSec: transcription.downbeatOffsetSec,
        strength: 1,
      };
  const { tempoBpm, downbeatOffsetSec } = tempoInfo;

  const rawOnsetBeats = deduped.map((n) =>
    secondsToBeats(n.onsetSec, tempoBpm, downbeatOffsetSec),
  );
  const grid = o.quantize.grid ?? inferGrid(rawOnsetBeats);
  const qOpts: QuantizeOptions = { ...DEFAULT_QUANTIZE_OPTIONS, ...o.quantize, grid };

  // --- 3. Cuantizacion -------------------------------------------------
  interface Staged {
    raw: RawNote;
    startBeat: Beats;
    durationBeats: Beats;
    startSec: number;
    endSec: number;
  }

  const staged: Staged[] = deduped.map((n, i) => {
    const startBeat = snapBeats(rawOnsetBeats[i]!, qOpts);
    const endBeatRaw = secondsToBeats(n.offsetSec, tempoBpm, downbeatOffsetSec);
    const endBeat = snapBeats(endBeatRaw, qOpts);
    const durationBeats = Math.max(qOpts.minDurationBeats, endBeat - startBeat);
    return {
      raw: n,
      startBeat,
      durationBeats,
      startSec: beatsToSeconds(startBeat, tempoBpm, downbeatOffsetSec),
      endSec: beatsToSeconds(startBeat + durationBeats, tempoBpm, downbeatOffsetSec),
    };
  });

  // --- 4. Eventos ------------------------------------------------------
  // Se reagrupa despues de cuantizar: notas que el modelo separo por 15 ms y la
  // rejilla ha unido deben formar un unico acorde.
  const handInput = staged.map((s) => ({
    midi: s.raw.midi,
    onsetSec: s.startSec,
    offsetSec: s.endSec,
  }));
  const chordWindow = o.hands.chordWindowSec ?? 0.05;
  const onsetEvents = groupByOnset(handInput, chordWindow);

  const eventIndexOf = new Array<number>(staged.length).fill(0);
  onsetEvents.forEach((ev, i) => {
    for (const member of ev.members) eventIndexOf[member] = i;
  });

  // --- 5. Manos --------------------------------------------------------
  const hands = separateHands(handInput, { ...o.hands, chordWindowSec: chordWindow });

  // --- 6. Digitacion ---------------------------------------------------
  const fingers = computeFingering(staged, hands, eventIndexOf);

  // --- Ensamblado de ScoreNote ----------------------------------------
  const notes: ScoreNote[] = staged.map((s, i) => ({
    id: i,
    midi: s.raw.midi,
    startSec: s.startSec,
    endSec: s.endSec,
    startBeat: s.startBeat,
    durationBeats: s.durationBeats,
    velocity: s.raw.velocity,
    hand: hands[i]!,
    finger: fingers[i]!,
    sectionIndex: 0,
    eventIndex: eventIndexOf[i]!,
    noteName: noteName(s.raw.midi, {
      keyRoot: transcription.keyRoot,
      keyIsMinor: transcription.keyIsMinor,
      naming: o.naming,
    }),
    minDifficulty: Difficulty.Original,
  }));

  // --- 7. Secciones ----------------------------------------------------
  const beatsPerMeasure =
    (transcription.timeSignature[0] * 4) / transcription.timeSignature[1];
  const sections = buildSections(
    notes,
    beatsPerMeasure,
    (b) => beatsToSeconds(b, tempoBpm, downbeatOffsetSec),
    o.sections,
  );
  for (const n of notes) {
    const idx = sections.findIndex((s) => n.startBeat >= s.startBeat && n.startBeat < s.endBeat);
    n.sectionIndex = idx >= 0 ? idx : Math.max(0, sections.length - 1);
  }

  // --- 8. Arreglos -----------------------------------------------------
  assignDifficultyLevels(notes);

  // --- Eventos de partitura --------------------------------------------
  const events: ScoreEvent[] = onsetEvents.map((ev, i) => {
    const members = notes.filter((n) => n.eventIndex === i);
    const label = labelChord(members.map((n) => n.midi));
    return {
      index: i,
      startSec: Math.min(...members.map((n) => n.startSec)),
      startBeat: Math.min(...members.map((n) => n.startBeat)),
      noteIds: members.map((n) => n.id),
      ...(label ? { chordLabel: label } : {}),
    };
  });

  return {
    meta,
    tempoBpm,
    timeSignature: transcription.timeSignature,
    keyRoot: transcription.keyRoot,
    keyIsMinor: transcription.keyIsMinor,
    notes,
    events,
    sections,
    lowestMidi: Math.min(...notes.map((n) => n.midi)),
    highestMidi: Math.max(...notes.map((n) => n.midi)),
    durationSec: Math.max(...notes.map((n) => n.endSec)),
    provenance: {
      transcriptionModel: transcription.model,
      pipelineVersion: PIPELINE_VERSION,
    },
  };
}

/**
 * Funde notas repetidas de la misma altura que se solapan.
 *
 * El detector de onsets a veces dispara dos veces sobre una misma nota larga
 * (el ataque y un refuerzo del armonico). Dos notas de la misma altura cuyos
 * ataques distan menos que la ventana de acorde son casi siempre la misma nota:
 * se quedan con el ataque mas temprano y el final mas tardio.
 */
function dedupeUnisons(notes: readonly RawNote[], windowSec = 0.05): RawNote[] {
  const out: RawNote[] = [];
  const lastByMidi = new Map<number, RawNote>();

  for (const n of notes) {
    const prev = lastByMidi.get(n.midi);
    if (prev && n.onsetSec - prev.onsetSec < windowSec) {
      prev.offsetSec = Math.max(prev.offsetSec, n.offsetSec);
      prev.velocity = Math.max(prev.velocity, n.velocity);
      prev.confidence = Math.max(prev.confidence, n.confidence);
      continue;
    }
    const copy = { ...n };
    out.push(copy);
    lastByMidi.set(n.midi, copy);
  }
  return out;
}

/** Resuelve la digitacion de ambas manos. */
function computeFingering(
  staged: ReadonlyArray<{ raw: RawNote }>,
  hands: readonly Hand[],
  eventIndexOf: readonly number[],
): Finger[] {
  const fingers = new Array<Finger>(staged.length).fill(1);

  for (const hand of [Hand.Left, Hand.Right]) {
    // Indices de esta mano, agrupados por evento y ordenados grave -> agudo.
    const byEvent = new Map<number, number[]>();
    for (let i = 0; i < staged.length; i++) {
      if (hands[i] !== hand) continue;
      const e = eventIndexOf[i]!;
      const list = byEvent.get(e);
      if (list) list.push(i);
      else byEvent.set(e, [i]);
    }

    const eventKeys = [...byEvent.keys()].sort((a, b) => a - b);
    const groups = eventKeys.map((e) =>
      byEvent.get(e)!.sort((a, b) => staged[a]!.raw.midi - staged[b]!.raw.midi),
    );
    const fingeringEvents: FingeringEvent[] = groups.map((g) => ({
      pitches: g.map((i) => staged[i]!.raw.midi),
    }));

    const solved = solveFingering(hand, fingeringEvents);
    solved.fingers.forEach((assignment, t) => {
      const group = groups[t]!;
      assignment.forEach((f, k) => {
        const idx = group[k];
        if (idx !== undefined) fingers[idx] = f;
      });
    });
  }

  return fingers;
}

function emptySong(meta: SongMeta, t: TranscriptionResult): Song {
  return {
    meta,
    tempoBpm: t.tempoBpm,
    timeSignature: t.timeSignature,
    keyRoot: t.keyRoot,
    keyIsMinor: t.keyIsMinor,
    notes: [],
    events: [],
    sections: [],
    lowestMidi: 60,
    highestMidi: 60,
    durationSec: 0,
    provenance: { transcriptionModel: t.model, pipelineVersion: PIPELINE_VERSION },
  };
}
