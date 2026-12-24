/**
 * Importar una cancion.
 *
 * Tres vias: buscar la cancion por su nombre, subir un archivo de audio, o
 * pegar un enlace de YouTube, TikTok o Instagram. No hay Spotify, y la
 * pantalla lo dice en vez de callarselo: es lo primero que la gente intenta, y
 * un mensaje claro ahorra el desconcierto de que "no funcione" sin saber por
 * que.
 *
 * La busqueda va primero porque es lo que se quiere hacer: quien abre esta
 * pantalla tiene en la cabeza una cancion, no un archivo. Lo que puede hacer
 * con ella depende de donde este. Con el servicio de transcripcion en marcha
 * -- un ordenador -- la trae y la transcribe sin que nadie copie una URL. Sin
 * el -- una tableta -- le da los enlaces a cada plataforma, porque ninguna
 * deja que una pagina se descargue su audio, y eso no se arregla con mas
 * codigo.
 *
 * El progreso se enseña por etapas con nombre -- descargando, transcribiendo,
 * leyendo las notas -- y no con una barra que avanza sola. La transcripcion
 * ronda el minuto, y durante ese minuto lo unico honesto es decir en que paso
 * va.
 */

import { useCallback, useEffect, useRef, useState } from "react";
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
import {
  canTranscribeLocally,
  serviceIsReachable,
  transcribeFileLocally,
} from "../lib/local-transcription";
import { BuscadorDeCanciones } from "../components/BuscadorDeCanciones";
import { type CancionEncontrada, localizadorDeBusqueda } from "../lib/buscar-canciones";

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
  const [nombreDeArchivo, setNombreDeArchivo] = useState<string | null>(null);
  /**
   * Segundos desde que arranco la importacion, no desde la etapa actual.
   *
   * Es lo que separa "va despacio" de "se colgo". Sin un numero que suba, una
   * palabra fija en pantalla no dice nada: el reloj si. Por eso la cuenta no
   * se reinicia al cambiar de etapa -- lo que importa es cuanto lleva uno
   * esperando en total.
   */
  const [segundos, setSegundos] = useState(0);
  const porcentaje = (() => {
    const m = stage?.match(/(\d+)\s*%/);
    return m ? Math.min(100, Number(m[1])) : null;
  })();
  useEffect(() => {
    if (stage === null) {
      setSegundos(0);
      return;
    }
    const desde = Date.now();
    const id = setInterval(() => setSegundos(Math.round((Date.now() - desde) / 1000)), 1000);
    return () => clearInterval(id);
  }, [stage === null]);
  const [error, setError] = useState<string | null>(null);
  const [serviceUrl, setServiceUrl] = useState(DEFAULT_SERVICE_URL);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const finish = useCallback(
    (
      transcription: Awaited<ReturnType<typeof transcribeFile>>,
      title: string,
      kind: SourceKind,
      reference: string,
      resolvedTitle?: string,
    ) => {
      setStage("Separando manos y calculando digitacion");
      const song = buildSong(transcription, {
        id: `${kind}-${Date.now()}`,
        title,
        source: { kind, reference, resolvedTitle },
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
      const title = file.name.replace(/\.[^.]+$/, "");
      setNombreDeArchivo(file.name);
      try {
        if (!serviceIsReachable(serviceUrl)) throw new Error("sin servicio alcanzable");
        const transcription = await transcribeFile(file, {
          baseUrl: serviceUrl,
          onProgress: setStage,
        });
        finish(transcription, title, SourceKind.AudioUpload, file.name);
        return;
      } catch (caught) {
        // Un error del propio servicio -- audio corrupto, formato que no sabe
        // leer -- no se arregla transcribiendo aqui: diria lo mismo.
        if (caught instanceof TranscriptionError) {
          setStage(null);
          setError(caught.message);
          return;
        }
        // Si no hay servicio al que llamar, que es lo normal en una tableta,
        // se transcribe en el dispositivo.
        if (!canTranscribeLocally()) {
          setStage(null);
          setError(
            `No se pudo contactar con el servicio en ${serviceUrl}, y este ` +
              "navegador no puede transcribir por su cuenta.",
          );
          return;
        }
      }

      try {
        setStage("Sin servicio: transcribiendo aqui");
        const transcription = await transcribeFileLocally(file, setStage);
        finish(transcription, title, SourceKind.AudioUpload, file.name);
      } catch (caught) {
        setStage(null);
        setError(
          caught instanceof Error
            ? `No se pudo transcribir el archivo: ${caught.message}`
            : "No se pudo transcribir el archivo.",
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
    // Un enlace hay que **descargarlo**, y eso solo lo puede hacer el
    // servicio. Si no hay forma de llegar a el, se dice aqui y ahora: antes
    // esto arrancaba una peticion que el navegador bloquea en silencio por ir
    // de https a http, y la pantalla se quedaba girando sin fin.
    if (!serviceIsReachable(serviceUrl)) {
      setError(
        "Esta pagina va por https y el servicio de transcripcion escucha en " +
          "http, asi que el navegador no deja llamarlo: es una regla suya, no " +
          "un fallo que se arregle con codigo. Baja el audio y subelo aqui " +
          "como archivo -- eso si funciona en la tableta -- o abre la app " +
          "desde el ordenador donde corre el servicio.",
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
          : `No se pudo contactar con el servicio en ${serviceUrl}. Un enlace ` +
            "hay que descargarlo antes de transcribirlo, y eso no se puede " +
            "hacer desde el navegador: desde una tableta, baja el audio y " +
            "subelo como archivo.",
      );
    }
  }, [finish, link, serviceUrl]);

  /**
   * Importar una cancion encontrada por su nombre.
   *
   * No se pega ninguna URL: se le da al servicio el titulo y el interprete
   * canonicos, y `yt-dlp` resuelve la busqueda. Como el video no lo eligio el
   * usuario, al terminar se ensena cual acabo usando -- si no coincide, al
   * menos se ve, en vez de quedar la duda de por que la partitura no se parece
   * a lo que esperaba.
   */
  const handleBuscada = useCallback(
    async (cancion: CancionEncontrada) => {
      setError(null);
      const titulo = `${cancion.titulo} — ${cancion.artista}`;
      try {
        const transcription = await transcribeLink(
          localizadorDeBusqueda(cancion.titulo, cancion.artista),
          { baseUrl: serviceUrl, onProgress: setStage },
        );
        finish(
          transcription,
          titulo,
          SourceKind.YouTube,
          `${cancion.titulo} ${cancion.artista}`,
          transcription.resolvedTitle,
        );
      } catch (caught) {
        setStage(null);
        setError(
          caught instanceof TranscriptionError
            ? caught.message
            : `No se pudo contactar con el servicio en ${serviceUrl}. Traer una ` +
              "cancion de una plataforma hay que hacerlo desde un ordenador con " +
              "el servicio en marcha: un navegador no puede descargarla.",
        );
      }
    },
    [finish, serviceUrl],
  );

  const busy = stage !== null;
  // Desde una pagina https no se puede llamar a un servicio en http, asi que en
  // una tableta no hay nada que importar: solo enlaces que abrir.
  const puedeImportarDeLaRed = serviceIsReachable(serviceUrl);

  return (
    <div className="import">
      <header className="import-header">
        <button type="button" className="ghost" onClick={onCancel} disabled={busy}>
          ← Biblioteca
        </button>
        <h1>Importar cancion</h1>
      </header>

      <BuscadorDeCanciones
        ocupado={busy}
        onImportar={puedeImportarDeLaRed ? (c) => void handleBuscada(c) : null}
      />

      <section className="import-panel">
        <div className="import-panel-cabeza">
          <span className="import-icono" aria-hidden="true">
            ♪
          </span>
          <div>
            <h2>Desde un archivo</h2>
            <p>mp3, wav, m4a, flac u ogg. Funciona tambien en la tableta.</p>
          </div>
        </div>
        {/* El selector del navegador se esconde detras de un boton propio: el
            de serie dice "ningun archivo seleccionado" en gris y parece que
            algo falta. */}
        <input
          ref={fileRef}
          className="visualmente-oculto"
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.flac,.ogg"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void handleFile(file);
          }}
        />
        <button type="button" disabled={busy} onClick={() => fileRef.current?.click()}>
          Elegir audio
        </button>
        {nombreDeArchivo ? <p className="import-elegido">{nombreDeArchivo}</p> : null}
      </section>

      <section className="import-panel">
        <div className="import-panel-cabeza">
          <span className="import-icono" aria-hidden="true">
            ⇥
          </span>
          <div>
            <h2>Desde un enlace</h2>
            <p>YouTube, TikTok o Instagram.</p>
          </div>
        </div>
        {/* Decirlo *antes* de pulsar. Enterarse de que no se puede despues de
            pegar la URL y esperar es el camino largo a la misma respuesta. */}
        {!puedeImportarDeLaRed ? (
          <p className="import-aviso">
            Un enlace hay que descargarlo, y eso solo lo hace el servicio de
            transcripcion. Esta pagina va por https y el servicio escucha en
            http, asi que el navegador no deja llamarlo. Usa «Desde un archivo»
            aqui mismo, o abre la app desde el ordenador donde corre el
            servicio.
          </p>
        ) : null}
        <div className="import-row">
          <input
            type="url"
            value={link}
            placeholder="https://www.youtube.com/watch?v=..."
            disabled={busy || !puedeImportarDeLaRed}
            onChange={(event) => setLink(event.target.value)}
          />
          <button
            type="button"
            onClick={() => void handleLink()}
            disabled={busy || !link.trim() || !puedeImportarDeLaRed}
          >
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

      {/* Mientras algo corre se ve que corre: la etapa con su nombre y los
          segundos que lleva. Una palabra quieta no se distingue de algo
          colgado, que es justo lo que hay que poder distinguir. */}
      {stage ? (
        <div className="progress-caja" role="status" aria-live="polite">
          <p className="progress">
            <span className="spinner" aria-hidden="true" /> {stage}…
            <span className="progress-tiempo">{segundos} s</span>
          </p>
          {/* Si la etapa trae un porcentaje, se dibuja: una barra que crece
              dice "avanza" de un vistazo, sin leer. */}
          {porcentaje === null ? null : (
            <span className="progress-barra">
              <span className="progress-relleno" style={{ width: `${porcentaje}%` }} />
            </span>
          )}
        </div>
      ) : null}
      {error ? (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
