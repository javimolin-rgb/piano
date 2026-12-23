# 07 — Modelo de datos

Los tipos que atraviesan el sistema, y por que tienen la forma que tienen.

```
RawNote              lo que el modelo oye            (segundos)
   │
   ▼  buildSong
ScoreNote            lo que el alumno toca           (segundos + pulsos + mano + dedo)
   │
   ▼  agrupacion
ScoreEvent           lo que el modo espera pide      (notas simultaneas)
```

## `RawNote` — lo que se oye

```ts
interface RawNote {
  midi: Midi;          // 21..108
  onsetSec: Seconds;
  offsetSec: Seconds;
  velocity: number;    // 1..127
  confidence: number;  // 0..1
}
```

`confidence` existe porque el emparejador la necesita: una nota de microfono con
poca confianza se descarta **en silencio**, ni acierto ni sobrante.

Hubo que separar dos cosas que al principio eran una. En el detector en vivo,
`strength` es el peso de una nota dentro de la mezcla y `confidence` es la
certeza de que esa nota esta ahi. Se vio al medir: la nota mas debil de un acorde
real puntuaba 0,22 de fuerza, y el emparejador —con `minConfidence: 0,5`— la
habria tirado por ruido siendo perfectamente real.

## `ScoreNote` — lo que se toca

```ts
interface ScoreNote {
  id: number;
  midi: Midi;
  startSec: Seconds;   durationBeats: Beats;
  endSec: Seconds;     startBeat: Beats;
  velocity: number;
  hand: Hand;              // izquierda o derecha
  finger: Finger;          // 1..5
  sectionIndex: number;
  eventIndex: number;
  noteName: string;        // enarmonicamente correcto para la tonalidad
  minDifficulty: Difficulty;
}
```

**Lleva el tiempo en segundos y en pulsos a la vez**, y es a proposito. Los
segundos son lo que el reloj necesita; los pulsos, lo que necesitan el compas, el
troceado en secciones y la rejilla. Recalcular uno desde el otro en cada
fotograma seria tirar trabajo ya hecho, y peor: dejaria dos fuentes de verdad que
pueden discrepar por redondeo.

`noteName` se calcula una vez, al construir la cancion, con la tonalidad ya
conocida. No es `["Do","Do#","Re",…][midi % 12]`: en Reb mayor esa tecla es Reb y
no Do#, y escribirla mal contradice cualquier partitura que el alumno tenga
delante.

`minDifficulty` es el nivel **minimo** en el que la nota aparece. Guardarlo en la
nota —en vez de tener tres canciones— permite cambiar de nivel sin reconstruir
nada: el motor filtra.

## `ScoreEvent` — lo que se pide

```ts
interface ScoreEvent {
  index: number;
  startSec: Seconds;
  startBeat: Beats;
  noteIds: number[];
  chordLabel?: string;   // "Am7", "C/G"…
}
```

Es la unidad por la que avanza el modo espera: el cursor se detiene en un evento
y no sigue hasta que **todas** sus notas estan tocadas, en cualquier orden.

`chordLabel` sale de comparar contra 16 tipos de acorde por 12 fundamentales, con
una puntuacion de `cubiertas − 1,5·faltantes − 1,2·sobrantes − complejidad +
fundamental_en_el_bajo`. Ese ultimo termino se añadio porque `[57,60,64,67]` salia
como `C6/A` en vez de `Am7`: las dos lecturas tienen exactamente las mismas clases
de altura, y lo unico que las distingue es **que nota esta abajo**.

## `PlayedNote` — lo que llega del alumno

```ts
interface PlayedNote {
  midi: Midi;
  timeSec: Seconds;        // reloj de SESION
  velocity: number;
  centsOffset?: number;    // solo el microfono
  confidence: number;
  source: InputSource;     // midi | microphone | touch
}
```

`source` no es informativa: cambia el comportamiento. Una nota tactil **suena**
(la app la toca), una de MIDI o microfono **no**, porque el piano del alumno ya
ha sonado y doblarla produce un eco.

`centsOffset` solo lo rellena el microfono, y es lo que permite calibrar la
afinacion: un piano acustico rara vez esta a 440 Hz exactos, y ademas se afina
*estirado*, con los agudos un poco altos y los graves un poco bajos a proposito.

## Por que el JSON del servicio ya viene en camelCase

El servicio de Python emite `onsetSec`, no `onset_sec`. Rompe la convencion de
Python a sabiendas, y a cambio **no hay capa de traduccion** entre el servicio y
`buildSong`: una capa asi no añade nada y es exactamente el sitio por donde se
cuela una errata que aparece tres capas mas abajo, donde ya no se sabe de donde
vino.

Los tipos internos de Python que nunca se serializan (`TempoEstimate`,
`Posteriorgram`) si usan snake_case: la convencion se rompe **solo en la
frontera**, que es donde tiene una razon.
