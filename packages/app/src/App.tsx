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
import type { Song } from "@anything-piano/core";
import { AudioEngine } from "./lib/audio-engine";
import { loadDemoSongs } from "./lib/demo-songs";
import { CalibrationScreen } from "./screens/CalibrationScreen";
import { ImportScreen } from "./screens/ImportScreen";
import { LibraryScreen } from "./screens/LibraryScreen";
import { PlayerScreen } from "./screens/PlayerScreen";

type Route =
  | { name: "library" }
  | { name: "import" }
  | { name: "player"; song: Song }
  | { name: "calibration"; song: Song | null };

export function App() {
  const audio = useMemo(() => new AudioEngine(), []);
  const [songs, setSongs] = useState<Song[]>(() => loadDemoSongs());
  const [route, setRoute] = useState<Route>({ name: "library" });
  const [inputLatencyMs, setInputLatencyMs] = useState(0);
  const [a4, setA4] = useState(440);

  const handleImported = useCallback((song: Song) => {
    setSongs((prev) => [song, ...prev]);
    setRoute({ name: "player", song });
  }, []);

  switch (route.name) {
    case "import":
      return (
        <ImportScreen
          onImported={handleImported}
          onCancel={() => setRoute({ name: "library" })}
        />
      );

    case "player":
      return (
        <PlayerScreen
          // La clave fuerza un motor de practica nuevo al cambiar de cancion:
          // reutilizar el estado entre piezas distintas no tiene sentido y seria
          // una fuente de fallos sutiles en la puntuacion.
          key={route.song.meta.id}
          song={route.song}
          audio={audio}
          inputLatencyMs={inputLatencyMs}
          a4={a4}
          onBack={() => setRoute({ name: "library" })}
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
            setRoute(route.song ? { name: "player", song: route.song } : { name: "library" });
          }}
          onBack={() =>
            setRoute(route.song ? { name: "player", song: route.song } : { name: "library" })
          }
        />
      );

    default:
      return (
        <LibraryScreen
          songs={songs}
          onOpen={(song) => setRoute({ name: "player", song })}
          onImport={() => setRoute({ name: "import" })}
        />
      );
  }
}
