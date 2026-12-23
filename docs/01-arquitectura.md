# 01 — Arquitectura

## La frontera

Todo el diseño cuelga de una sola linea divisoria:

```
servicio  →  TranscriptionResult   que notas suenan y cuando, en segundos
cliente   →  Song                  compases, manos, digitacion, secciones
```

**El servicio responde que suena. El cliente decide como se toca.**

Parece una distincion menor y no lo es. La transcripcion es la parte cara: un
minuto de computo por cancion, un modelo que ocupa memoria, una GPU si se quiere
ir rapido. La musicalizacion —trocear en compases, repartir manos, digitar,
dividir en secciones, generar los tres niveles de dificultad— es barata y, sobre
todo, **es la parte que el usuario quiere cambiar**.

Alguien que practica va a querer la mano izquierda sola, luego el nivel facil,
luego la seccion 3 en bucle. Si la musicalizacion viviera en el servidor, cada
uno de esos cambios seria un viaje a la red. Con la frontera donde esta, son
microsegundos en el dispositivo y la cancion ya transcrita no se vuelve a tocar.

La consecuencia practica: **`TranscriptionResult` se puede guardar y `Song` se
puede tirar y reconstruir**. Es el unico artefacto que merece la pena persistir.

## Los cuatro paquetes

```
packages/core   el nucleo musical      sin DOM, sin audio, sin red
packages/dsp    la escucha en vivo     sin DOM, sin React
packages/app    la aplicacion          React + canvas + WebAudio
services/…      la transcripcion       Python
```

### `core` no toca nada

No importa `window`, ni `AudioContext`, ni `fetch`. El motor de practica recibe
pulsos de reloj y notas tocadas, y devuelve el estado que hay que dibujar. Eso
permite **simular una sesion entera en una prueba**: tocar un acorde mal, luego
bien, esperar seis segundos simulados, comprobar que el cursor no se movio. Son
las pruebas que mas valor tienen de todo el repositorio, y solo existen porque el
motor no sabe que hay una pantalla.

### `dsp` tampoco

El detector de microfono recibe bloques de `Float32Array` y devuelve notas. No
sabe de donde vienen los bloques. Por eso se puede probar contra el sintetizador
del propio paquete, que es la unica forma honesta de probar un detector de
alturas: con sinusoides puras no se demuestra nada, porque el problema real no es
encontrar una frecuencia sino decidir cuales de los picos del espectro son notas
y cuales armonicos de otras notas.

### `app` es la unica que conoce el navegador

Y dentro de ella, la division es por coste de dibujo:

| | Como se dibuja | Por que |
| --- | --- | --- |
| Piano roll | Canvas | Cientos de notas a la vista en un pasaje denso; con un elemento por nota el navegador no llega a 60 fps |
| Teclado | Elementos | 88 como mucho, y solo cambian cuando cambia el acorde; el DOM da accesibilidad y tacto gratis |

## El reloj

Hay tres relojes en el sistema y conviene no confundirlos nunca:

| Reloj | De donde sale | Para que |
| --- | --- | --- |
| Sesion | `performance.now()` desde que se pulso "Tocar" | Fechar lo que el alumno toca |
| Cancion | Sesion × velocidad, **congelado al esperar** | Posicion dentro de la pieza |
| Audio | `AudioContext.currentTime` | Programar lo que suena |

Dos errores reales salieron de aqui, y los dos son el mismo error con dos caras:

1. **La entrada fechaba con el reloj equivocado.** Usaba `performance.now()`
   absoluto, que lleva corriendo desde que se abrio la pestaña, mientras el motor
   contaba desde cero. Cada nota caia miles de segundos en el futuro y el
   emparejador la descartaba por estar fuera de ventana. El sintoma —la tecla
   correcta no hace nada— no apunta a ninguna de las dos piezas.

2. **El acompañamiento se programaba con el reloj de dibujo.** El bucle de
   `requestAnimationFrame` se retrasa justo cuando hay muchas notas en pantalla,
   que es cuando mas se nota que el acompañamiento se arrastra. Ahora se programa
   por adelantado contra el reloj de audio, que corre en su propio hilo.

La regla que queda: **lo que suena se programa con el reloj de audio; lo que se
juzga se fecha con el reloj de sesion; lo que se dibuja se lee del de cancion.**

## Por que el estado no pasa por React

El tiempo de cancion cambia sesenta veces por segundo. Meterlo en el estado de
React serian sesenta renders por segundo de la pantalla entera.

En vez de eso, el tiempo vive en una referencia que el piano roll lee desde su
propio bucle de dibujo, y por el estado de React pasa solo lo que de verdad
cambia de vez en cuando: si esta esperando, que notas faltan, la puntuacion. Hay
una funcion explicita, `hasVisibleChange`, que compara los dos estados y decide
si merece la pena re-renderizar.

Resultado: mover el cursor cuesta **cero** renders.
