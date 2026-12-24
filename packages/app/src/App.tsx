/**
 * Raiz de la aplicacion.
 *
 * Encaminamiento a mano, con un estado: son cuatro pantallas y meter un router
 * seria mas codigo del que ahorra. Lo unico que vive aqui arriba es lo que tiene
 * que sobrevivir al cambio de pantalla: la biblioteca, la calibracion y el motor
 * de audio.
 *
 * El motor de audio se crea una sola vez
 * -------------------------------------
 * Un `AudioContext` por pantalla acabaria con varios abiertos a la vez, y los
 * navegadores limitan cuantos admiten; ademas, volver de la calibracion al
 * reproductor cortaria el sonido. Se crea uno y se pasa a quien lo necesite.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Difficulty, type Song } from "@anything-piano/core";
import { AudioEngine } from "./lib/audio-engine";
import { loadDemoSongs } from "./lib/demo-songs";
import { type Biblioteca, abrirBiblioteca, mezclar } from "./lib/biblioteca";
import { guardarAjustes, leerAjustesDeLaUrl } from "./lib/ajustes-servicio";
import { CalibrationScreen } from "./screens/CalibrationScreen";
import { ImportScreen } from "./screens/ImportScreen";
import { LibraryScreen } from "./screens/LibraryScreen";
import { PlayerScreen } from "./screens/PlayerScreen";
import { SeccionesScreen } from "./screens/SeccionesScreen";
import {
  type ProgresoDeCancion,
  fraccionAprendida,
  guardarRepeticiones,
  leerProgreso,
} from "./lib/progreso";

type Route =
  | { name: "library" }
  | { name: "import" }
  /** Las partes de una cancion: la puerta de entrada a practicarla. */
  | { name: "secciones"; song: Song }
  | { name: "player"; song: Song; seccion: number | null }
  | { name: "calibration"; song: Song | null };

/**
 * El almacen del navegador, o null donde no exista.
 *
 * Safari en navegacion privada lanza al *acceder* a `localStorage`, no solo
 * al escribir, asi que la comprobacion va dentro de un try.
 */
function almacenDelNavegador(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function App() {
  const audio = useMemo(() => new AudioEngine(), []);
  // Las de ejemplo estan desde el primer fotograma; las guardadas aparecen en
  // cuanto el almacen contesta. Al reves -- esperar a la base para pintar
  // nada -- la app abriria en blanco cada vez.
  const demo = useMemo(loadDemoSongs, []);
  const [songs, setSongs] = useState<Song[]>(demo);
  const bibliotecaRef = useRef<Biblioteca | null>(null);
  const [guardaCanciones, setGuardaCanciones] = useState(true);

  /**
   * Emparejar con el servicio abriendo un enlace.
   *
   * El ordenador que publica el servicio imprime un enlace con la direccion y
   * la llave dentro; abrirlo en la tableta deja la app configurada sin
   * teclear nada. La llave se borra de la barra en cuanto se guarda: asi no
   * viaja en el `Referer` ni se va con el enlace si se comparte la pagina.
   */
  const [emparejado, setEmparejado] = useState<string | null>(null);
  useEffect(() => {
    const ajustes = leerAjustesDeLaUrl(window.location.search);
    if (!ajustes) return;
    try {
      guardarAjustes(ajustes, window.localStorage);
    } catch {
      guardarAjustes(ajustes, null);
    }
    setEmparejado(new URL(ajustes.url).hostname);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  useEffect(() => {
    let vivo = true;
    void (async () => {
      const biblioteca = await abrirBiblioteca();
      if (!vivo) return;
      bibliotecaRef.current = biblioteca;
      if (!biblioteca) {
        setGuardaCanciones(false);
        return;
      }
      const guardadas = await biblioteca.todas();
      if (vivo) setSongs(mezclar(guardadas, demo));
    })();
    return () => {
      vivo = false;
    };
  }, [demo]);
  const [route, setRoute] = useState<Route>({ name: "library" });
  const almacen = useMemo(almacenDelNavegador, []);
  const [progreso, setProgreso] = useState<ProgresoDeCancion>({});
  const [difficulty, setDifficulty] = useState(Difficulty.Easy);
  const [inputLatencyMs, setInputLatencyMs] = useState(0);
  const [a4, setA4] = useState(440);

  /** Abre una cancion por sus partes, cargando lo que ya se llevaba hecho. */
  const abrirCancion = useCallback(
    (song: Song) => {
      setProgreso(leerProgreso(song.meta.id, almacen));
      setRoute({ name: "secciones", song });
    },
    [almacen],
  );

  const handleImported = useCallback(
    (song: Song) => {
      setSongs((prev) => mezclar([song], prev));
      abrirCancion(song);
      // Se guarda sin esperar: transcribir ya ha costado minutos y la pantalla
      // no debe quedarse parada por una escritura. Si falla, la cancion sigue
      // en memoria y se avisa.
      void bibliotecaRef.current?.guardar(song).catch(() => setGuardaCanciones(false));
    },
    [abrirCancion],
  );

  const borrarCancion = useCallback((song: Song) => {
    setSongs((prev) => prev.filter((s) => s.meta.id !== song.meta.id));
    void bibliotecaRef.current?.borrar(song.meta.id).catch(() => undefined);
  }, []);

  // El avance de cada cancion se lee del almacen al pintar la biblioteca. Son
  // unas pocas canciones y una lectura de texto corto: no merece una cache que
  // haya que invalidar cada vez que se termina una vuelta.
  const avance = useMemo(() => {
    const salida: Record<string, number> = {};
    for (const s of songs) {
      salida[s.meta.id] = fraccionAprendida(leerProgreso(s.meta.id, almacen), s.sections.length);
    }
    return salida;
  }, [songs, almacen, progreso]);

  switch (route.name) {
    case "import":
      return (
        <ImportScreen
          onImported={handleImported}
          onCancel={() => setRoute({ name: "library" })}
        />
      );

    case "secciones":
      return (
        <SeccionesScreen
          key={route.song.meta.id}
          song={route.song}
          progreso={progreso}
          difficulty={difficulty}
          onDifficulty={setDifficulty}
          onPracticar={(seccion) => setRoute({ name: "player", song: route.song, seccion })}
          onBack={() => setRoute({ name: "library" })}
        />
      );

    case "player":
      return (
        <PlayerScreen
          // La clave fuerza un motor de practica nuevo al cambiar de cancion:
          // reutilizar el estado entre piezas distintas no tiene sentido y seria
          // una fuente de fallos sutiles en la puntuacion.
          // La clave incluye la seccion: cambiar de parte tiene que empezar
          // un motor nuevo, no continuar el anterior con otro rango.
          key={`${route.song.meta.id}:${route.seccion ?? "entera"}`}
          song={route.song}
          audio={audio}
          seccionInicial={route.seccion}
          difficulty={difficulty}
          onDifficulty={setDifficulty}
          onRepeticiones={(seccion, hechas) => {
            setProgreso(guardarRepeticiones(route.song.meta.id, seccion, hechas, almacen));
          }}
          inputLatencyMs={inputLatencyMs}
          a4={a4}
          onBack={() => setRoute({ name: "secciones", song: route.song })}
          onCalibrate={() => setRoute({ name: "calibration", song: route.song })}
        />
      );

    case "calibration":
      return (
        <CalibrationScreen
          audio={audio}
          inputLatencyMs={inputLatencyMs}
          a4={a4}
          onApply={(next) => {
            setInputLatencyMs(next.inputLatencyMs);
            setA4(next.a4);
            setRoute(route.song ? { name: "secciones", song: route.song } : { name: "library" });
          }}
          onBack={() =>
            setRoute(route.song ? { name: "secciones", song: route.song } : { name: "library" })
          }
        />
      );

    default:
      return (
        <LibraryScreen
          songs={songs}
          avance={avance}
          guardaCanciones={guardaCanciones}
          puedeBorrar={(id) => !demo.some((s) => s.meta.id === id)}
          onBorrar={borrarCancion}
          onOpen={abrirCancion}
          onImport={() => setRoute({ name: "import" })}
          emparejado={emparejado}
        />
      );
  }
}
