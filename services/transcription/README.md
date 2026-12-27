# Servicio de transcripcion

Convierte una grabacion en notas de piano. Es la primera mitad del recorrido que
hace una cancion dentro de Anything Piano:

```
fuente  ->  [ servicio ]  ->  TranscriptionResult  ->  [ cliente ]  ->  Song
 audio          Python          notas en segundos        TypeScript     compases,
 enlace                                                                 manos,
                                                                        digitacion
```

El servicio responde **que suena y cuando**. El cliente decide **como se toca**.
Esa frontera permite rehacer la musicalizacion -- otro troceado, otra digitacion,
otro nivel de dificultad -- sin volver a pasar el audio por el modelo, que es la
parte cara.

## Uso

```bash
pip install -e .
```

```bash
anything-piano-transcribe cancion.mp3 -o tutorial.json
```

```bash
anything-piano-transcribe "https://www.youtube.com/watch?v=..." -o tutorial.json
```

```bash
python -m anything_piano.server --port 8765
```

| Ruta | Que hace |
| --- | --- |
| `GET /health` | estado y modelo cargado |
| `POST /transcribe` | cuerpo = audio crudo |
| `POST /transcribe-link` | cuerpo = `{"source": "https://..."}` |
| `GET /jobs/<id>` | estado de un trabajo asincrono |

Con la cabecera `Prefer: respond-async` la peticion devuelve `202` y un
identificador de trabajo, que es como funciona el servicio real: transcribir
lleva del orden de un minuto y ninguna peticion HTTP debe esperar tanto.

## Como decide que nota es cada nota

Es lo que mas importa del servicio, porque de ello depende que el modo espera
pida la tecla correcta. **Una nota inventada es peor que una nota perdida**: deja
al alumno pulsando una tecla que la cancion nunca tuvo, y el modo espera no
avanza hasta que la pulse.

El modelo produce tres matrices tiempo x 88 teclas, como en *Onsets and Frames*
(Hawthorne y otros, ISMIR 2018): ataque, sostenimiento y velocidad. La regla de
decodificacion es la del articulo: **una nota nace solo donde dispara el ataque y
vive mientras el sostenimiento la mantenga.**

Encima de eso hay cuatro criterios que no salieron de razonar sino de medir, cada
uno puesto para matar una clase concreta de nota fantasma:

**Suelo absoluto de audibilidad.** Todo el resto del criterio es relativo al
fotograma: se toma el pico y se aceptan las candidatas que no esten demasiado por
debajo. En un fotograma con musica funciona; en uno practicamente mudo el "pico"
es ruido de fondo, y medido contra si mismo el ruido sale sobresaliente. De ahi
salian notas graves inventadas con confianza 0,95 y velocidad 1, es decir 48 dB
por debajo de todo lo demas. Es el unico criterio absoluto del modelo.

**Prueba de tonalidad.** El suelo anterior se mide contra el nivel de la propia
grabacion, lo que deja un hueco: en una grabacion que es *toda* ruido, el ruido
es su propia referencia. Lo que distingue una nota del ruido no es el nivel sino
la concentracion -- una nota concentra su energia en unas pocas teclas y deja el
resto vacio; el ruido la reparte entre las 88. Medido como pico/mediana, el ruido
blanco se queda entre 4 y 7 y cualquier musica pasa de 110.

**Filtro de faldon espectral.** En los bordes de una nota, y sobre todo al soltar
la tecla, los dos semitonos vecinos llegan al 60 % del pico: la nota cambia de
amplitud dentro de la ventana de analisis, y modular una sinusoide es
ensancharla. En fuerza no se distingue de una segunda menor real, asi que se mide
la **forma**: un faldon es un unico maximo ensanchado y baja segun se aleja; dos
notas tocadas a la vez dan dos maximos, cada uno sostenido por sus propios
parciales. Hay una prueba dedicada a que las segundas menores de verdad
sobrevivan.

**El fundamental se exige, no se sugiere.** Los parciales solo suben, asi que la
energia en el bin del fundamental es la unica evidencia que ninguna nota mas
aguda puede haber puesto ahi. Antes bastaba con encontrar el 3er o el 5o parcial,
y eso se rompe en cuanto hay un acorde: en Do mayor, el 3er parcial del Do3
fantasma cae justo sobre el **Sol4 realmente tocado**, y el fantasma pasaba el
filtro con evidencia prestada.

Y uno mas, que no mata fantasmas sino que recupera notas perdidas:

**Margen entre el ataque y el cuerpo.** Las dos ramas no cruzan su umbral a la
vez: el ataque es una derivada y culmina a mitad de la subida, cuando el nivel
todavia no ha llegado. Tomarlo al pie de la letra hacia que la nota naciera y
muriera en el mismo fotograma, y se notaba justo en la primera nota de cada
frase, la unica que no tiene otra sonando que le levante el nivel de partida: en
una escala se detectaban siete de ocho. Ahora se concede un margen de 60 ms, y la
nota se sigue fechando en el ataque, que es donde el oido la situa.

## Lo que se midio

Once casos sinteticos, 64 notas: melodias, acordes, escalas, cadencias, texturas
a dos manos y pasajes rapidos.

| | |
| --- | --- |
| Notas inventadas | 0 |
| Notas perdidas | 0 |
| Error de ataque medio | 4-9 ms |
| Error de ataque maximo | 21 ms |

Los 21 ms peores quedan muy por debajo de los 50 ms que el motor de practica
considera un acierto perfecto, que es lo que se buscaba: que el margen se lo
lleve entero el alumno y no el transcriptor.

Las pruebas sintetizan con serie armonica, inarmonicidad y decaimiento por
parcial. Probar un detector de alturas con sinusoides puras no demuestra nada,
porque el problema real no es encontrar una frecuencia sino decidir cuales de los
picos del espectro son notas y cuales armonicos de otras notas.

## Limites conocidos

**Las 16 teclas mas graves (La0 a Do2) se informan una octava alta.** Con el tope
de ventana de la CQT, los bins por debajo de 69 Hz valen cero *por construccion*,
no por silencio, asi que de La0 a Do2 no hay fundamental que medir y el modelo
informa del 2o parcial. No es distinguible: quien toca Do2 y quien toca Do3 dejan
la misma huella por encima del piso, asi que no hay informacion con la que
acertar. Subir el tope se probo y se midio -- cuesta cuatro veces mas y acierta
en *menos* casos, porque la ventana larga empeora la resolucion temporal y parte
notas en dos. Lo resuelve el modelo entrenado, que aprende el registro grave por
el patron de armonicos en vez de exigir el fundamental. Hay una prueba que fija
este comportamiento por escrito para que se vea si cambia.

**El modelo por defecto es una linea base de procesado de senal.** Se confunde
con notas enmascaradas en mezclas densas y alarga las notas cuando el pedal de
resonancia esta pisado. `OnsetsAndFramesModel` documenta la arquitectura de
produccion y su contrato, y **falla explicitamente** si no encuentra los pesos en
vez de degradarse en silencio.

**No hay Spotify, y no puede haberlo.** Su API no entrega el audio, solo
metadatos y fragmentos de treinta segundos. La app real tampoco lo ofrece.

## Mapa de los modulos

| Modulo | Que hace |
| --- | --- |
| `ingest.py` | clasifica la fuente y la convierte en forma de onda |
| `audio.py` | carga, remuestreo a 22050 Hz y normalizacion por pico |
| `cqt.py` | transformada de Q constante, 3 bins por semitono, nucleo disperso |
| `model.py` | posteriorgramas: linea base espectral y contrato del modelo entrenado |
| `transcribe.py` | decodificacion de posteriorgramas a notas |
| `key.py` | tonalidad por los perfiles de Krumhansl y Kessler |
| `tempo.py` | tempo, fase y compas por banco de peines |
| `schema.py` | el contrato de datos con el cliente, en camelCase |
| `cli.py` | linea de comandos |
| `server.py` | API HTTP |

## Pruebas

```bash
python -m pytest
```

## Ponerlo en linea para usarlo desde la tableta

La app publicada va por `https`, y ninguna pagina `https` puede llamar a
`http://127.0.0.1`. Por eso desde el iPad no se puede importar por enlace
mientras el servicio solo escuche en este ordenador.

### Un doble clic

Doble clic en `publicar.command`. O desde una terminal:

```bash
./publicar.sh
```

No hace falta decirle donde esta la app: lo deduce del repositorio. Hace una
llave nueva, arranca el servicio, abre un tunel `https` hacia el e imprime un
enlace -- con un codigo QR si hay `qrencode`, y copiado al portapapeles en Mac
-- que deja la app configurada al abrirlo en la tableta. No hay nada que
teclear ahi.

Si la app esta publicada en otro sitio, se lo dices:
`./publicar.sh https://donde/sea/`.

Necesita `cloudflared` (`brew install cloudflared`), y `yt-dlp` y `ffmpeg` para
los enlaces. Mientras la ventana siga abierta, el iPad importa por enlace;
Ctrl-C lo para todo.

El enlace lleva la llave dentro. Queda en el historial del navegador de la
tableta y la app la borra de la barra de direcciones nada mas guardarla. Se
asume a sabiendas: esa llave no abre nada tuyo, solo deja usar tu servicio
mientras el tunel este abierto, y la alternativa es teclear cuarenta y ocho
caracteres al azar en una tableta.

### Por que un tunel y no la nube

Medido desde una IP de centro de datos: YouTube deja leer los datos del video
pero devuelve **403 al descargar el audio**. Es el bloqueo que las plataformas
aplican a las IP de los proveedores de nube, y no se arregla con
configuracion.

| | Subir un archivo | Enlace de YouTube |
|---|---|---|
| **Tunel a este ordenador** | funciona | funciona, porque sale por tu IP de casa |
| **Servicio en la nube** | funciona | casi seguro que no |

El tunel necesita este ordenador encendido. La nube no, y sigue valiendo la
pena si lo que quieres es quitarle a la tableta el trabajo de transcribir
archivos.

### En la nube, si aun asi la quieres

El contenedor esta hecho y lleva ffmpeg y yt-dlp dentro. Compilado y probado:
transcribe una pieza de cinco minutos en diez segundos **dentro de un limite
de 1 GB** (68 MB de uso real), exige llave, y el proceso no corre como root.

```bash
cd services/transcription && fly launch --no-deploy --copy-config --name EL-NOMBRE-QUE-QUIERAS
```

```bash
fly secrets set ANYTHING_PIANO_TOKEN="$(openssl rand -hex 24)" ANYTHING_PIANO_ORIGINS="https://TUUSUARIO.github.io"
```

```bash
fly deploy
```

Queda en `https://EL-NOMBRE.fly.dev`. Esa direccion y la llave van en «Servicio
de transcripcion», dentro de «Importar cancion». `fly secrets list` solo dice
que la llave existe, no su valor, asi que guardala al crearla.

Con Google Cloud Run es el mismo contenedor:

```bash
gcloud run deploy piano-transcripcion --source . --allow-unauthenticated --memory 1Gi --set-env-vars ANYTHING_PIANO_ORIGINS=https://TUUSUARIO.github.io --set-secrets ANYTHING_PIANO_TOKEN=piano-token:latest
```

### La llave no es opcional

Escuchar fuera de `localhost` sin `ANYTHING_PIANO_TOKEN` **esta prohibido en el
codigo**: el servidor se niega a arrancar. No es celo. Este servicio descarga
lo que se le pida y gasta un nucleo por peticion; publicado sin llave es un
servicio de descargas gratuito para cualquiera que de con la URL, a nombre de
quien lo monto, y nadie se entera hasta que llega la factura.

`/health` es la unica ruta sin llave, porque el hosting necesita sondearla para
saber si el contenedor vive y la app la usa para distinguir «no hay nadie ahi»
de «la llave es otra».
