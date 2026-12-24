/**
 * Biblioteca: lo que el usuario ya puede tocar.
 *
 * Cada ficha enseña lo que de verdad decide si una pieza sirve hoy: su tono y su
 * tempo, cuantas secciones tiene -- porque se aprende por secciones, no entera
 * -- y de donde salio. La procedencia no es un adorno: una transcripcion
 * automatica puede equivocarse, y quien lo sabe interpreta distinto una nota
 * rara.
 */

import { noteName, type Song } from "@anything-piano/core";

export interface LibraryScreenProps {
  songs: readonly Song[];
  /** Fraccion aprendida de cada cancion, de 0 a 1, por id. */
  avance: Readonly<Record<string, number>>;
  onOpen: (song: Song) => void;
  onImport: () => void;
}

const SOURCE_LABEL: Record<string, string> = {
  audio_upload: "Audio subido",
  youtube: "YouTube",
  tiktok: "TikTok",
  instagram: "Instagram",
  sheet_scan: "Partitura escaneada",
  midi: "MIDI",
  public_library: "Biblioteca publica",
};

function keyLabel(song: Song): string {
  const tonic = noteName(60 + song.keyRoot, {
    keyRoot: song.keyRoot,
    keyIsMinor: song.keyIsMinor,
    withOctave: false,
  });
  return `${tonic} ${song.keyIsMinor ? "menor" : "mayor"}`;
}

function durationLabel(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function LibraryScreen(props: LibraryScreenProps) {
  const { songs, onOpen, onImport } = props;
  return (
    <div className="library">
      <header className="library-header">
        <div>
          <h1>Anything Piano</h1>
          <p>Importa cualquier cancion y aprendela al piano, nota a nota.</p>
        </div>
        <button type="button" onClick={onImport}>
          Importar cancion
        </button>
      </header>

      <ul className="song-grid">
        {songs.map((song) => (
          <li key={song.meta.id}>
            <button type="button" className="song-card" onClick={() => onOpen(song)}>
              <h2>{song.meta.title}</h2>
              {song.meta.artist ? <p className="song-artist">{song.meta.artist}</p> : null}
              {/* El avance solo aparece cuando hay algo que contar: un 0% en
                  cada tarjeta de una biblioteca nueva no informa, desanima. */}
              {(props.avance[song.meta.id] ?? 0) > 0 ? (
                <p className="song-avance">
                  <span
                    className="song-avance-barra"
                    style={{ width: `${Math.round((props.avance[song.meta.id] ?? 0) * 100)}%` }}
                  />
                  <span className="song-avance-cifra">
                    {Math.round((props.avance[song.meta.id] ?? 0) * 100)}%
                  </span>
                </p>
              ) : null}
              <dl className="song-facts">
                <div>
                  <dt>Tono</dt>
                  <dd>{keyLabel(song)}</dd>
                </div>
                <div>
                  <dt>Tempo</dt>
                  <dd>{Math.round(song.tempoBpm)} bpm</dd>
                </div>
                <div>
                  <dt>Duracion</dt>
                  <dd>{durationLabel(song.durationSec)}</dd>
                </div>
                <div>
                  <dt>Secciones</dt>
                  <dd>{song.sections.length}</dd>
                </div>
              </dl>
              <p className="song-source">
                {SOURCE_LABEL[song.meta.source.kind] ?? song.meta.source.kind}
                {" · "}
                {song.notes.length} notas
              </p>
            </button>
          </li>
        ))}
      </ul>

      {songs.length === 0 ? (
        <p className="empty">
          Todavia no hay canciones. Importa un audio o pega un enlace para
          empezar.
        </p>
      ) : null}
    </div>
  );
}
