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

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildSong,
  SourceKind,
  type Song, parseMidiFile, MidiFileError } from "@anything-piano/core";
import {
  classifyLink,
  PLAZO_DE_CONTACTO_MS,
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
import {
  type AjustesDelServicio,
  esRemoto,
  guardarAjustes,
  leerAjustes,
} from "../lib/ajustes-servicio";

export interface ImportScreenProps {
  onImported: (song: Song) => void;
  onCancel: () => void;
}

const SOURCE_FOR_KIND: Record<string, SourceKind> = {
  youtube: SourceKind.YouTube,
  tiktok: SourceKind.TikTok,
  instagram: SourceKind.Instagram,
};

/**
 * Un MIDI empieza siempre por "MThd". Mirarlo evita dos errores molestos: un
 * .mid que en realidad es un mp3 renombrado, y -- mucho mas frecuente -- un
 * MIDI de verdad que llega con otra extension o sin ninguna.
 */
async function pareceMidi(file: File): Promise<boolean> {
  try {
    const cabecera = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    return (
      cabecera.length === 4 &&
      cabecera[0] === 0x4d &&
      cabecera[1] === 0x54 &&
      cabecera[2] === 0x68 &&
      cabecera[3] === 0x64
    );
  } catch {
    return /\.midi?$/i.test(file.name);
  }
}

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
  // La URL y la llave se escriben una vez y sobreviven a cerrar la pestana:
  // en una tableta, volver a teclear una direccion larga en cada visita es
  // motivo suficiente para no usar el servicio remoto.
  const almacen = useMemo(() => {
    try {
      // Safari en navegacion privada lanza al *acceder*, no al usar.
      return window.localStorage;
    } catch {
      return null;
    }
  }, []);
  const [ajustes, setAjustes] = useState(() => leerAjustes(almacen));
  const { url: serviceUrl, token } = ajustes;
  const cambiarAjustes = useCallback(
    (patch: Partial<AjustesDelServicio>) => {
      setAjustes((previos) => {
        const nuevos = { ...previos, ...patch };
        guardarAjustes(nuevos, almacen);
        return nuevos;
      });
    },
    [almacen],
  );
  const [estadoServicio, setEstadoServicio] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const midiRef = useRef<HTMLInputElement | null>(null);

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

  /**
   * Un MIDI no se transcribe: ya trae las notas.
   *
   * Es la unica via de importar que no necesita nada mas que la tableta --
   * ni servicio, ni ordenador encendido, ni tunel -- porque no hay audio que
   * analizar: la altura y la duracion de cada nota estan escritas en el
   * fichero. Por eso tampoco se equivoca nunca de nota.
   */
  const handleMidi = useCallback(
    async (file: File) => {
      setError(null);
      setNombreDeArchivo(file.name);
      setStage("Leyendo el MIDI");
      try {
        const datos = new Uint8Array(await file.arrayBuffer());
        const { transcription, info } = parseMidiFile(datos);
        // El nombre que el fichero se da a si mismo suele ser mejor que el del
        // archivo, que a menudo es un codigo de descarga.
        const title = info.nombre ?? file.name.replace(/\.[^.]+$/, "");
        finish(transcription, title, SourceKind.Midi, file.name);
      } catch (caught) {
        setStage(null);
        setError(
          caught instanceof MidiFileError
            ? `No se pudo leer el MIDI: ${caught.message}.`
            : "No se pudo leer el MIDI.",
        );
      }
    },
    [finish],
  );

  const handleFile = useCallback(
    async (file: File) => {
      setError(null);
      const title = file.name.replace(/\.[^.]+$/, "");
      setNombreDeArchivo(file.name);
      // Se mira el contenido, no solo la extension: un MIDI descargado llega a
      // veces como .bin o sin nada, y mandarlo al transcriptor de audio solo
      // daria un error que no explica nada.
      if (await pareceMidi(file)) {
        await handleMidi(file);
        return;
      }
      try {
        if (!serviceIsReachable(serviceUrl)) throw new Error("sin servicio alcanzable");
        const transcription = await transcribeFile(file, {
          baseUrl: serviceUrl,
          token,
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
    [finish, handleMidi, serviceUrl, token],
  );

  /**
   * Comprueba que hay servicio al otro lado **y que la llave vale**.
   *
   * Sin esto, la primera senal de que algo esta mal llega despues de subir el
   * audio y esperar. Son dos preguntas distintas con dos arreglos distintos,
   * asi que se hacen las dos:
   *
   * - `/health` no pide llave, asi que responde "¿hay alguien ahi?".
   * - `/jobs/<inventado>` si la pide: con la llave buena contesta 404 "no
   *   existe ese trabajo", con una mala 401. Sondear solo `/health` decia
   *   "Conectado" con la llave equivocada, que es la peor respuesta posible:
   *   afirma que todo esta bien justo antes de fallar.
   */
  const probarServicio = useCallback(async () => {
    setEstadoServicio("Probando…");
    const base = serviceUrl.replace(/\/$/, "");
    let modelo: string | undefined;
    try {
      const r = await fetch(`${base}/health`, {
        signal: AbortSignal.timeout(PLAZO_DE_CONTACTO_MS),
      });
      if (!r.ok) {
        setEstadoServicio(`Contesta, pero con error ${r.status}.`);
        return;
      }
      modelo = ((await r.json()) as { model?: string }).model;
    } catch {
      setEstadoServicio(
        serviceIsReachable(serviceUrl)
          ? "No contesta. Comprueba la direccion y que este arrancado."
          : "Esta pagina va por https y esa direccion es http: el navegador no deja.",
      );
      return;
    }

    try {
      const r = await fetch(`${base}/jobs/comprobacion-de-llave`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(PLAZO_DE_CONTACTO_MS),
      });
      if (r.status === 401) {
        setEstadoServicio(
          token
            ? "El servicio responde, pero la llave no es la suya."
            : "El servicio responde y pide llave. Pegala aqui arriba.",
        );
        return;
      }
    } catch {
      // Si la segunda pregunta no llega, la primera ya dijo que hay servicio.
    }
    setEstadoServicio(`Todo listo${modelo ? ` · ${modelo}` : ""}.`);
  }, [serviceUrl, token]);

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
        token,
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
  }, [finish, link, serviceUrl, token]);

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
    [finish, serviceUrl, token],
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
            𝅘𝅥
          </span>
          <div>
            <h2>Desde un MIDI</h2>
            <p>
              Las notas exactas, sin transcribir nada. No necesita servicio ni
              ordenador: se lee aqui mismo.
            </p>
          </div>
        </div>
        <input
          ref={midiRef}
          className="visualmente-oculto"
          type="file"
          accept=".mid,.midi,audio/midi,audio/x-midi"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void handleMidi(file);
          }}
        />
        <button type="button" disabled={busy} onClick={() => midiRef.current?.click()}>
          Elegir MIDI
        </button>
      </section>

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
          accept="audio/*,.mp3,.wav,.m4a,.flac,.ogg,.mid,.midi,audio/midi"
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

      <details className="import-panel" open={esRemoto(serviceUrl)}>
        <summary>Servicio de transcripcion</summary>
        <p className="import-ayuda">
          En este ordenador: <code>python -m anything_piano.server</code>. Para
          usarlo desde la tableta tiene que ir por <code>https</code> y llevar
          llave; en <code>services/transcription/README.md</code> estan las dos
          formas de conseguirlo.
        </p>
        <label className="import-campo">
          <span>Direccion</span>
          <input
            type="url"
            value={serviceUrl}
            placeholder="https://mi-servicio.fly.dev"
            onChange={(event) => cambiarAjustes({ url: event.target.value })}
            disabled={busy}
          />
        </label>
        <label className="import-campo">
          <span>Llave</span>
          <input
            type="password"
            value={token}
            placeholder={esRemoto(serviceUrl) ? "obligatoria fuera de casa" : "no hace falta en local"}
            autoComplete="off"
            onChange={(event) => cambiarAjustes({ token: event.target.value })}
            disabled={busy}
          />
        </label>
        <div className="import-row">
          <button type="button" disabled={busy} onClick={() => void probarServicio()}>
            Probar conexion
          </button>
          {estadoServicio ? <span className="import-elegido">{estadoServicio}</span> : null}
        </div>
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
