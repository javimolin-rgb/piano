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

import { useCallback, useMemo, useState } from "react";
import { Difficulty, type Song } from "@anything-piano/core";
import { AudioEngine } from "./lib/audio-engine";
import { loadDemoSongs } from "./lib/demo-songs";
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
  const [songs, setSongs] = useState<Song[]>(() => loadDemoSongs());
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
      setSongs((prev) => [song, ...prev]);
      abrirCancion(song);
    },
    [abrirCancion],
  );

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
          onOpen={abrirCancion}
          onImport={() => setRoute({ name: "import" })}
        />
      );
  }
}
