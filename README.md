# Anything Piano — estudio y recreacion

Estudio a fondo de **Anything Piano: Toca canciones**
([App Store](https://apps.apple.com/cl/app/anything-piano-toca-canciones/id6761146933),
Songscription Inc.) y recreacion funcional de su esqueleto: importar una cancion
cualquiera, transcribirla a piano roll, repartir las notas entre las dos manos,
calcular la digitacion, trocearla en secciones y **escuchar el piano real para
avanzar nota a nota**.

```
   fuente            servicio (Python)              cliente (TypeScript)
┌───────────┐   ┌────────────────────────┐   ┌──────────────────────────────┐
│ mp3 / wav │   │ CQT → posteriorgramas  │   │ cuantizar → eventos → manos  │
│ YouTube   │──▶│ → notas (s) → tono,    │──▶│ → digitacion → secciones     │
│ TikTok    │   │    tempo, compas       │   │ → niveles de dificultad      │
│ Instagram │   └────────────────────────┘   └──────────────┬───────────────┘
└───────────┘    "que suena y cuando"                       │ "como se toca"
                                                            ▼
                                              ┌──────────────────────────────┐
                 MIDI / microfono / tactil ──▶│ motor de practica: el reloj, │
                                              │ el modo espera, la puntuacion│
                                              └──────────────────────────────┘
```

---

## Parte I — Que es la app real

Lo que sigue son **hechos observados** de la ficha de la App Store, el sitio del
fabricante y su documentacion de ayuda. Lo que es deduccion mia esta marcado
como tal.

### Identidad

| | |
| --- | --- |
| Editor | Songscription Inc. ("Play Anything") |
| Paquete | `com.songscription.app` |
| Categoria | Educacion |
| Precio | Gratis con compras dentro de la app |
| Requiere | iOS 18 o posterior |

Tiene un producto hermano, **Songscription**, que es un transcriptor de audio a
partitura. Anything Piano es ese motor de transcripcion puesto al servicio de
aprender a tocar: el fabricante dice entrenar sus propios modelos de
transcripcion.

### Que acepta al importar

- Archivos de audio subidos (mp3, wav, m4a).
- Enlaces de **YouTube, TikTok e Instagram**.
- **No hay Spotify.** No es un olvido ni una limitacion comercial: la API de
  Spotify no entrega el audio, solo metadatos y fragmentos de treinta segundos,
  asi que ningun servicio de este tipo puede transcribir desde ahi.
- La importacion de partituras existe en Songscription, el producto hermano, no
  (todavia) en Anything Piano.

El tutorial tarda **en torno a un minuto** en generarse. El plan gratuito da
unas cuantas conversiones mas una biblioteca publica; el de pago quita el
limite.

### Que hace con la cancion

Produce un **piano roll interactivo** (no partitura) y lo parte en trozos que se
aprenden de uno en uno. Las herramientas de practica que el fabricante enumera
son exactamente estas:

- bajar la velocidad,
- repetir una seccion en bucle,
- una mano cada vez,
- numeros de dedo,
- nombres de nota,
- etiquetas de acorde,
- y, textualmente, **«Wait mode holds the song until you play the right note»**.

Hay tres niveles de dificultad (facil, intermedio, el original) y un "modo
maestria" que toca la pieza entera y luego informa de lo que has fallado.

### Como escucha

Por **teclado MIDI** (Bluetooth o USB) **o por microfono**: el fabricante insiste
en que «un piano acustico o digital funciona sin ningun cable». Esa es la
promesa dificil del producto, y es donde se concentra la parte interesante de la
ingenieria.

### Lo que no se puede observar desde fuera

El reparto de manos y la digitacion automatica estan anunciados en el producto
hermano («Split the notes into left and right hands», «automatic piano
fingering»), pero **ni el algoritmo ni los parametros son publicos**. Todo lo que
este repositorio implementa de esas dos partes es una reconstruccion a partir de
la literatura academica, no una copia: se dice en cada sitio de donde sale cada
cosa.

---

## Parte II — La recreacion

### Que hay aqui

| Paquete | Que es |
| --- | --- |
| `packages/core` | El nucleo musical: alturas, cuantizacion, manos, digitacion, acordes, secciones, arreglo, emparejador y motor de practica. Sin DOM, sin audio: una maquina de estados pura que se puede simular entera en una prueba. |
| `packages/dsp` | La escucha en vivo: transformada de Q constante, deteccion de ataques, extraccion polifonica de alturas, detector de microfono, puente MIDI, calibracion y sintesis. Tambien transcribe una grabacion entera, para que la app funcione donde no hay servidor. |
| `packages/app` | La aplicacion: biblioteca, importacion, piano roll, teclado, marcador, controles y calibracion. |
| `services/transcription` | El servicio de transcripcion en Python: de una grabacion a notas. |

```bash
npm install && npm run build && npm test     # 345 pruebas
npm run dev                                   # la app en http://localhost:5173

cd services/transcription && pip install -e . && python -m pytest   # 103 pruebas
python -m anything_piano.server               # el servicio, en el puerto 8765
```

La app esta publicada en **https://javimolin-rgb.github.io/piano/** y se puede
anadir a la pantalla de inicio de una tableta: abre sin barra del navegador,
funciona sin red y transcribe en el propio dispositivo cuando no hay servicio
al que llamar.

### Documentacion a fondo

| Documento | De que trata |
| --- | --- |
| [01 — Arquitectura](docs/01-arquitectura.md) | Por que la frontera esta donde esta, y que gana cada lado |
| [02 — Recorrido de la transcripcion](docs/02-pipeline-transcripcion.md) | De la fuente a las notas, etapa por etapa |
| [03 — Deteccion de notas](docs/03-deteccion-de-notas.md) | **Los parametros que deciden la precision**, y por que cada uno |
| [04 — Separacion de manos](docs/04-separacion-de-manos.md) | Como se reparten las notas sin probar 2^n combinaciones |
| [05 — Digitacion](docs/05-digitacion.md) | El modelo de Parncutt (1997), sus doce reglas y su tabla |
| [06 — Motor de practica](docs/06-motor-de-practica.md) | Los dos relojes y el modo espera |
| [07 — Modelo de datos](docs/07-modelo-de-datos.md) | Los tipos que atraviesan el sistema |

---

## Como se aprende una cancion aqui

Una pieza no se aprende tocandola entera. Se trocea en partes de un par de
compases, se repite cada una **tres veces** y solo entonces se pasa a la
siguiente. Esa es la diferencia entre practicar y estrellarse, y por eso las
partes son la **puerta de entrada** a una cancion y no una opcion escondida en
un menu: al abrir una pieza lo primero que se ve es en que parte vas.

- Cada parte guarda **cuantas vueltas** lleva, no un "hecha" de si o no, asi
  que dejarla a las dos no pierde esas dos.
- El progreso vive en el dispositivo. Practicar una frase hoy y la siguiente
  manana es lo normal; sin guardarlo, cada visita empieza de cero y la
  pantalla no puede decir cual toca ahora.
- Al terminar la tanda, el camino evidente es la parte siguiente. Aprender una
  pieza es encadenar partes.
- La **cancion entera** sigue ahi, sin repeticiones, para cuando ya te sabes
  las partes: eso es tocar, no aprender.

Medir esto destapo un fallo que llevaba tiempo escondido: la lista de notas
que el motor espera se calculaba **una sola vez**, al crearlo. Cambiar de
parte, de mano o de dificultad guardaba la opcion nueva y dejaba al motor
pidiendo las notas de antes. Parecia funcionar porque la pantalla si cambiaba.
Ahora esas tres opciones rehacen la lista, y hay seis pruebas que lo fijan.

## Las cuatro preguntas del encargo

### 1. Que pasa cuando se importa una cancion

Antes de las ocho etapas hay una anterior que el producto real no tiene y que
aqui hacia falta: **encontrar la cancion**. Quien abre "importar" tiene en la
cabeza una cancion, no un archivo ni una URL. Se escribe el nombre y se busca.

La busqueda tiene dos capas, y la de abajo no depende de nadie:

- Los **enlaces a cada plataforma** se construyen aqui mismo, porque una
  busqueda de YouTube es una URL con el texto dentro. Aunque el catalogo este
  caido, limitando o haya cambiado de politica, la pantalla sigue haciendo lo
  que se le pide.
- Encima, cuando contesta, un **catalogo** ofrece las versiones concretas. Con
  el titulo y el interprete canonicos los enlaces aciertan: "Clair de Lune
  Walter Gieseking" encuentra esa grabacion, "clair de lune" a secas encuentra
  cualquier cosa.

El catalogo es MusicBrainz, y la eleccion se midio desde un navegador de
verdad, que es la unica prueba que vale para una pagina estatica:

| | |
| --- | --- |
| API de datos de YouTube, Spotify | Piden clave, y una clave en el paquete que descarga el navegador es publica |
| `itunes.apple.com` | **403** a cualquier navegador; con agente de iPad redirige a `musics://` para abrir su app, que un `fetch` no puede seguir. Desde `curl` contesta 200, que es justo la trampa |
| Deezer | No manda cabeceras de otro origen: "failed to fetch" |
| **MusicBrainz** | **200**, con `access-control-allow-origin: *` |

Con el servicio en marcha, elegir una version la trae y la transcribe sin que
nadie copie una URL: `yt-dlp` resuelve `ytsearch1:` por su cuenta. Como la
grabacion la elige el, el reproductor ensena **cual** acabo usando. Sin
servicio -- una tableta -- quedan los enlaces, porque ninguna plataforma deja
que una pagina se descargue su audio, y eso no se arregla con mas codigo.

Luego, las ocho etapas, en este orden, y el orden importa:

1. **Resolver la fuente.** Un archivo se lee; un enlace se descarga con `yt-dlp`.
   El dominio se compara contra el *host*, no como subcadena de la URL: buscar
   "youtube" dentro del enlace daria por bueno `https://ejemplo.com/?x=youtube.com`,
   y los parametros de consulta los escribe quien manda el enlace.
2. **Acondicionar el audio.** Mono, 22050 Hz, normalizado por pico. 22050 basta
   porque el parcial mas agudo que interesa es el Do8 (4186 Hz) y unos pocos
   armonicos suyos, muy por debajo de los 11025 Hz de Nyquist; y por pico, no por
   sonoridad, para conservar las diferencias de fuerza que alimentan la velocidad
   de cada nota.
3. **Transcribir.** CQT → posteriorgramas de ataque, sostenimiento y velocidad →
   notas. Es la parte cara y la que decide todo lo demas.
4. **Estimar tono y tempo.** El tono decide como se escribe cada tecla negra (la
   misma tecla es Fa# en Sol mayor y Solb en Reb mayor); el tempo decide la
   rejilla.
5. **Cuantizar.** Con fuerza 0,85 y tolerancia 0,5: una nota a medio camino entre
   dos subdivisiones **se deja donde esta**, porque moverla seria inventarse el
   ritmo.
6. **Agrupar en eventos.** Las notas simultaneas forman un evento, que es la
   unidad por la que avanza el modo espera. Cada evento se ancla en su *primer*
   ataque, para que un arpegio rapido no se encadene en un acorde gigante.
7. **Repartir manos y calcular digitacion.** Ver abajo.
8. **Trocear en secciones y generar los niveles de dificultad.**

Del 5 en adelante todo es del cliente, y eso permite rehacer la musicalizacion
—otro troceado, otra digitacion, otro nivel— **sin volver a pasar el audio por el
modelo**.

### 2. Que parametros deciden a que nota corresponde cada sonido

Esta desarrollado en [03 — Deteccion de notas](docs/03-deteccion-de-notas.md).
En corto, los que de verdad mueven la aguja:

| Parametro | Valor | Por que ese |
| --- | --- | --- |
| Tolerancia de altura | **±35 cents** | En cents y no en Hz: a 55 Hz un semitono son 3,3 Hz y a 3520 Hz son 209 Hz. En cents la tolerancia es constante en todo el teclado. |
| Bins por semitono (CQT) | **3** | Permite ver un piano desafinado 20 cents sin confundir la tecla. Se colapsan por *maximo*, no por media, porque promediar diluiria la energia con dos bins vacios. |
| Inarmonicidad | **B = 2·10⁻⁴** | La cuerda de un piano no es ideal: el parcial k esta en `k·f0·√(1+B·k²)`, no en `k·f0`. Buscar los parciales donde la cuerda ideal los pondria es perderlos. |
| Suelo de audibilidad | **1/400 del nivel de ataque** | El **unico** criterio absoluto. Todo lo demas es relativo al fotograma, y medido contra si mismo el ruido del silencio sale sobresaliente. |
| Concentracion minima | **pico/mediana ≥ 20** | Separa musica de ruido: el ruido blanco se queda en 4-7, cualquier musica pasa de 110. |
| Faldon espectral | **≥ 0,9 del bin contiguo** | Un faldon es un unico maximo ensanchado; dos notas dan dos maximos. Asi se descartan los semitonos falsos **sin** perder las segundas menores reales. |
| Umbral de ataque / sostenimiento | **0,5 / 0,4** | La regla de *Onsets and Frames*: una nota nace donde dispara el ataque y vive mientras el sostenimiento la mantenga. |
| Margen ataque→cuerpo | **60 ms** | El ataque es una derivada y culmina a mitad de la subida, antes de que el nivel llegue. Sin margen, la primera nota de cada frase nacia y moria en el mismo fotograma. |

Medido sobre once casos sinteticos (64 notas): **ninguna nota inventada, ninguna
perdida** en el rango util, con un error de ataque medio de 4-9 ms y maximo de 21
ms, holgadamente por debajo de los 50 ms que el motor considera perfectos.

Hay un limite real y esta documentado: las **16 teclas mas graves** (La0 a Do2) se
informan una octava alta, porque el tope de ventana de la CQT deja sus
fundamentales a cero por construccion. Se midio subir el tope: cuesta cuatro
veces mas y acierta en *menos* casos.

### 3. Como espera a oir la nota antes de seguir

Dos relojes que no se mezclan nunca:

- **tiempo de sesion**: el del reloj real, el que avanza mientras el alumno mira
  la pantalla;
- **tiempo de cancion**: la posicion dentro de la pieza, que avanza a `speed`
  veces el de sesion y **se congela mientras espera**.

El cursor avanza hasta el ataque del siguiente evento y ahi se detiene, pegado a
la linea de ataque. No reanuda hasta que el emparejador da el evento **entero**
por resuelto: en un acorde no basta con una nota, hacen falta todas, en cualquier
orden. Una nota equivocada no avanza nada y se anota como sobrante; una octava
equivocada tampoco, porque la equivalencia de octava esta desactivada por
defecto.

Tres detalles que se notan al usarlo:

- **Buffer de preataque.** Las notas tocadas un poco antes de que el cursor
  llegue no se tiran: se guardan y se aplican al activarse el evento. Sin eso,
  quien se adelanta 80 ms recibe un "nota incorrecta" por tocar justo lo que
  tocaba.
- **El modo espera no mide el tiempo.** El cursor esta parado esperando *a esa
  nota*, asi que la desviacion no seria un retraso ritmico sino lo que el alumno
  tarda en pensar. Contarla llenaria el marcador de "te retrasas tres segundos"
  justo en el modo que existe para quitar la prisa.
- **Las notas de poca confianza se descartan en silencio**, ni acierto ni
  sobrante: en el microfono son ruido, y penalizarlas haria que una sala viva
  arruinara la puntuacion.

### 4. Como reparte las notas entre las dos manos

El problema parece exponencial —cada nota a una de dos manos, 2^n repartos— pero
no lo es, porque **las manos no se cruzan casi nunca**. Dentro de un evento, un
reparto sin cruce queda definido por un unico numero: cuantas notas, de grave a
agudo, van a la izquierda. Un evento de n notas tiene **n+1** repartos candidatos
en vez de 2^n, y encadenarlos a lo largo de la pieza es un Viterbi.

El coste de un reparto suma seis terminos: apertura de cada mano (cuadratico mas
alla de una octava comoda), movimiento respecto a donde estaba la mano
—multiplicado por una urgencia `1/(1+Δt/τ)`, porque moverse rapido cuesta y
moverse con tiempo no—, sesgo de tessitura, cruce, equilibrio y traspaso.

Dos detalles que costaron encontrar:

- El punto de corte **no** es el Do central, sino la **mediana de las alturas
  ponderada por duracion**: asi una nota larga del bajo pesa mas que un adorno
  rapido, y una pieza escrita toda en agudo sube su corte en vez de mandarlo todo
  a la derecha.
- Hubo que **quitar** el decaimiento de la mano ociosa hacia una posicion neutra.
  Parecia razonable, pero dejaba que la mano parada se teletransportara gratis, y
  una melodia a una sola voz se repartia entre las dos manos.

La digitacion se calcula despues, mano a mano, con el modelo de **Parncutt,
Sloboda, Clarke, Raekallio y Desain (1997)**: su Tabla 1 esta transcrita
literalmente del articulo y sus doce reglas implementadas una a una. Esta contado
en [05 — Digitacion](docs/05-digitacion.md), con la unica extension propia
—necesaria para acordes, que el articulo no cubre— marcada como tal.

---

## Lo que se midio

Nada de lo que sigue es una estimacion. Cada numero sale de una bateria de
casos sinteticos con la verdad conocida, y hay una prueba que lo fija para que
se note si cambia.

### Oir el piano de verdad

| | Antes | Ahora |
| --- | --- | --- |
| Teclas solas identificadas exactamente | 13/88 | **72/88** |
| Pares de semitonos contiguos separados | 19/87 | **71/87** |
| Bateria de punta a punta | 0/7 | **7/7** |
| Ataques de mas por nota | hasta 3 | **0** |
| Notas inventadas a partir de ruido blanco | — | **0** |

Las 16 teclas que fallan son exactamente la zona ciega documentada de la
ventana (MIDI 21-36). Por encima de ese piso no hay ni una equivocacion.

### Transcribir una grabacion

16 casos, 82 notas, las **mismas ondas** para los dos caminos:

| | Halladas | De mas |
| --- | --- | --- |
| Servicio de Python | **78/82** | 1 |
| Navegador | **77/82** | 1 |

### Convertirla en cancion tocable

Cuatro piezas de mano conocida, 40 notas:

| | Antes | Ahora |
| --- | --- | --- |
| Notas en su sitio | 40/40 | 40/40 |
| Notas en su mano | 24/40 | **40/40** |
| Tempos correctos | 3/4 | **4/4** |

---

## Honestidad sobre el alcance

Esto es una recreacion de la **estructura y el funcionamiento**, no una copia:

- El codigo de la app real no es publico. Nada de aqui esta descompilado ni
  copiado; lo que no se puede observar desde fuera se reconstruye desde la
  literatura y se dice de donde sale.
- El modelo de transcripcion por defecto es una **linea base de procesado de
  senal**, no una red entrenada. `OnsetsAndFramesModel` documenta la arquitectura
  de produccion y su contrato, y **falla diciendolo** si no encuentra los pesos,
  en vez de degradarse en silencio.
- No hay cuentas, ni pagos, ni sincronizacion en la nube, ni biblioteca publica
  de verdad.
- Los limites medidos estan escritos donde se ven, con una prueba que los fija
  para que se note si cambian.

## Importar un MIDI propio

Es la via mas exacta y la unica que no necesita nada mas que la tableta: un
MIDI ya trae la altura y la duracion de cada nota escritas, asi que no hay nada
que transcribir ni en lo que equivocarse. Ni servicio, ni ordenador encendido,
ni tunel.

El lector esta escrito a mano en `packages/core/src/midi-file.ts`, sin
dependencias. Entiende los formatos 0, 1 y 2, el estado heredado (eventos que
omiten su byte de estado, comunisimos en pasajes rapidos), los cambios de tempo
a mitad de pieza, la division SMPTE, el pedal de resonancia, la armadura y el
nombre de la pista, que se usa como titulo. Descarta el canal 10, que es
percusion. Una nota que el fichero nunca suelta se cierra al final de su pista
en vez de perderse.

Lo que saca se comprobo nota por nota contra `mido`, una implementacion
independiente, en ficheros de formato 0 y 1, con cambios de tempo, acordes a
dos manos, pedal y percusion: coincide en altura, instante, duracion y
velocidad. Los casos que `mido` no genera -- estado heredado, nota sin soltar,
tecla repetida antes de soltarla, division SMPTE -- se construyen byte a byte
en las pruebas.

Desde ahi sigue por la tuberia de siempre, asi que separa manos, parte la pieza
y calcula digitacion igual que una transcripcion. Se reconoce por el contenido
("MThd"), no por la extension, de modo que un MIDI descargado con otro nombre
tambien entra.

## Si el microfono no oye

El umbral de ruido se mide contra el fondo de la sala, no contra una constante,
asi que se adapta al sitio y al aparato. Medido con una pieza de cuatro notas a
48 kHz y ruido de sala de 1e-4: antes no se detectaba **nada** por debajo de
0,024 de RMS; ahora se detectan las cuatro hasta 0,0005, unas seis veces mas
flojo, sin que aparezca ni una nota falsa en silencio ni en ruido de 0,02.

Era una constante en tres sitios, no en uno: el ataque, la primera pasada y la
del grave. Cambiar solo el primero no mueve ni una medida, porque los ataques
pasan y las notas se caen calladas al resolverse.

Y si aun asi no llega, la pantalla de tocar lo dice en vez de callarse:
«Escuchando…» mientras abre, «Te oigo muy flojo. Acerca la tableta al piano» o
«No oigo nada. Mira que el microfono no este tapado». Quedarse en silencio era
indistinguible de estar rota.

## Lo que no se puede hacer desde la tableta, y por que

La pagina va por `https` y el servicio de transcripcion escucha en
`http://127.0.0.1:8765`. Ningun navegador deja que una pagina segura llame a
una direccion insegura, asi que **desde el iPad no se puede importar por
enlace**: no es un fallo que se arregle con codigo, es una regla del
navegador. La pantalla lo dice antes de pulsar, no despues de esperar.

Lo que si funciona en la tableta, de punta a punta y verificado en el sitio
publicado:

1. Buscar el nombre y abrir la cancion en YouTube, Spotify o Apple Music.
2. Bajar el audio por los medios de cada uno.
3. «Desde un archivo»: se transcribe **en el propio dispositivo**, con
   porcentaje a la vista.
4. La cancion queda guardada en IndexedDB y sigue ahi al recargar.

Para importar por enlace desde la tableta, el servicio tiene que ir por
`https`. Un comando lo deja listo:

```bash
cd services/transcription && ./publicar.sh
```

Imprime un enlace -- y un QR -- que configura la app al abrirlo en la tableta,
sin teclear nada. Va por un tunel a este ordenador y no por la nube porque,
medido, **desde una IP de centro de datos YouTube devuelve 403 al bajar el
audio**. Los detalles y la alternativa en la nube estan en
`services/transcription/README.md`.

El catalogo de busqueda (MusicBrainz) admite una consulta por segundo y
contesta `503` al pasarse. Por eso se busca al pulsar y no mientras se
escribe, se reintenta dos veces respetando la cabecera `retry-after`, y lo ya
buscado se recuerda. Si aun asi esta ocupado, los enlaces a las plataformas
siguen funcionando: la pantalla lo dice.
