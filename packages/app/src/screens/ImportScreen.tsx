/**
 * Importar una cancion.
 *
 * Reproduce las dos vias del producto real: subir un archivo de audio, o pegar
 * un enlace de YouTube, TikTok o Instagram. No hay Spotify, y la pantalla lo
 * dice en vez de callarselo: es lo primero que la gente intenta, y un mensaje
 * claro ahorra el desconcierto de que "no funcione" sin saber por que.
 *
 * El progreso se enseña por etapas con nombre -- descargando, transcribiendo,
 * leyendo las notas -- y no con una barra que avanza sola. La transcripcion
 * ronda el minuto, y durante ese minuto lo unico honesto es decir en que paso
 * va.
 */

import { useCallback, useRef, useState } from "react";
import {
  buildSong,
  SourceKind,
  type Song,
} from "@anything-piano/core";
import {
  classifyLink,
  DEFAULT_SERVICE_URL,
  transcribeFile,
  transcribeLink,
  TranscriptionError,
} from "../lib/transcription-client";

export interface ImportScreenProps {
  onImported: (song: Song) => void;
  onCancel: () => void;
}

const SOURCE_FOR_KIND: Record<string, SourceKind> = {
  youtube: SourceKind.YouTube,
  tiktok: SourceKind.TikTok,
  instagram: SourceKind.Instagram,
};

export function ImportScreen({ onImported, onCancel }: ImportScreenProps) {
  const [link, setLink] = useState("");
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [serviceUrl, setServiceUrl] = useState(DEFAULT_SERVICE_URL);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const finish = useCallback(
    (transcription: Awaited<ReturnType<typeof transcribeFile>>, title: string, kind: SourceKind, reference: string) => {
      setStage("Separando manos y calculando digitacion");
      const song = buildSong(transcription, {
        id: `${kind}-${Date.now()}`,
        title,
        source: { kind, reference },
        createdAt: new Date().toISOString(),
      });
      setStage(null);
      onImported(song);
    },
    [onImported],
  );

  const handleFile = useCallback(
    async (file: File) => {
      setError(null);
      try {
        const transcription = await transcribeFile(file, { baseUrl: serviceUrl, onProgress: setStage });
        finish(transcription, file.name.replace(/\.[^.]+$/, ""), SourceKind.AudioUpload, file.name);
      } catch (caught) {
        setStage(null);
        setError(
          caught instanceof TranscriptionError
            ? caught.message
            : `No se pudo contactar con el servicio en ${serviceUrl}. ` +
              "Arrancalo con: python -m anything_piano.server",
        );
      }
    },
    [finish, serviceUrl],
  );

  const handleLink = useCallback(async () => {
    setError(null);
    const kind = classifyLink(link.trim());
    if (kind === null) {
      setError(
        /spotify/i.test(link)
          ? "Spotify no se puede transcribir: su API no entrega el audio, solo " +
            "metadatos y fragmentos de treinta segundos. Prueba con el mismo " +
            "tema en YouTube."
          : "Ese enlace no es de YouTube, TikTok ni Instagram.",
      );
      return;
    }
    try {
      const transcription = await transcribeLink(link.trim(), {
        baseUrl: serviceUrl,
        onProgress: setStage,
      });
      finish(transcription, link.trim(), SOURCE_FOR_KIND[kind] ?? kind, link.trim());
    } catch (caught) {
      setStage(null);
      setError(
        caught instanceof TranscriptionError
          ? caught.message
          : `No se pudo contactar con el servicio en ${serviceUrl}.`,
      );
    }
  }, [finish, link, serviceUrl]);

  const busy = stage !== null;

  return (
    <div className="import">
      <header className="import-header">
        <button type="button" className="ghost" onClick={onCancel} disabled={busy}>
          ← Biblioteca
        </button>
        <h1>Importar cancion</h1>
      </header>

      <section className="import-panel">
        <h2>Desde un archivo</h2>
        <p>mp3, wav, m4a, flac u ogg.</p>
        <input
          ref={fileRef}
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.flac,.ogg"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void handleFile(file);
          }}
        />
      </section>

      <section className="import-panel">
        <h2>Desde un enlace</h2>
        <p>YouTube, TikTok o Instagram.</p>
        <div className="import-row">
          <input
            type="url"
            value={link}
            placeholder="https://www.youtube.com/watch?v=..."
            disabled={busy}
            onChange={(event) => setLink(event.target.value)}
          />
          <button type="button" onClick={() => void handleLink()} disabled={busy || !link.trim()}>
            Transcribir
          </button>
        </div>
      </section>

      <details className="import-panel">
        <summary>Servicio de transcripcion</summary>
        <p>
          La transcripcion corre en <code>services/transcription</code>. Arrancalo
          con <code>python -m anything_piano.server</code>.
        </p>
        <input
          type="url"
          value={serviceUrl}
          onChange={(event) => setServiceUrl(event.target.value)}
          disabled={busy}
        />
      </details>

      {stage ? (
        <p className="progress" role="status">
          <span className="spinner" aria-hidden="true" /> {stage}…
        </p>
      ) : null}
      {error ? (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
