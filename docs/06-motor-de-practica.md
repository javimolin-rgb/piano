# 06 — Motor de practica

> *«como espera a escuchar la nota del piano para continuar y solo sigue si
> detecta el sonido de esa nota en particular»*

## Los dos relojes

Todo el motor cabe en esta distincion:

| Reloj | Que es | Cuando avanza |
| --- | --- | --- |
| **Sesion** | El tiempo real desde que se pulso "Tocar" | Siempre |
| **Cancion** | La posicion dentro de la pieza | `sesion × velocidad`, **y se congela al esperar** |

Lo que el alumno toca se fecha con el **de sesion**. Lo que se dibuja se lee del
**de cancion**. Esa separacion es lo que hace que el modo espera sea una linea de
codigo y no una maquina de estados.

```ts
if (this.waiting) {
  // el tiempo de cancion no se mueve
} else {
  this.songTimeSec += (sessionSec - this.lastSessionSec) * speed;
}
```

## Los tres modos

| Modo | El cursor | Para que |
| --- | --- | --- |
| **Espera** | Se detiene en cada evento hasta que esta completo | Aprender las notas sin presion de tiempo |
| **Seguir** | Avanza siempre; las notas no tocadas se fallan | Tocar a tiempo |
| **Escuchar** | Avanza y toca la pieza entera | Oir como suena |

## Como funciona la espera, paso a paso

1. El cursor avanza hasta el ataque del siguiente evento y **se detiene ahi**,
   pegado a la linea de ataque.
2. El evento se "arma": sus notas pasan a `pendingMidis`, se encienden en el
   teclado y la linea de ataque se pone amarilla.
3. Cada nota que llega se compara con las pendientes.
4. El cursor **no se mueve** hasta que no queda ninguna pendiente.

En un acorde hacen falta **todas** las notas, en **cualquier orden**. Una nota
equivocada no avanza nada y se anota como sobrante. Una octava equivocada
tampoco: la equivalencia de octava esta desactivada por defecto, porque un Do3
en vez de un Do4 es un error que hay que corregir, no una variante aceptable.

## Las cuatro decisiones que se notan al usarlo

### 1. El buffer de preataque

Las notas que llegan **antes** de que el cursor alcance el evento no se tiran: se
guardan 0,35 s y se aplican en cuanto el evento se arma.

Sin esto, quien se adelanta 80 ms —algo completamente normal— recibe un "nota
incorrecta" por tocar exactamente lo que tocaba. El buffer es corto a proposito:
lo justo para cubrir la anticipacion humana, no tanto como para que una nota
suelta de hace un segundo se cuele como acierto.

### 2. La confianza baja se descarta en silencio

Ni acierto ni sobrante: **no pasa nada**.

Es una decision sobre el microfono. Una habitacion viva, un ventilador, una silla
que cruje producen detecciones de poca confianza constantemente. Contarlas como
notas sobrantes haria que la puntuacion dependiera de la acustica de la sala en
vez de de como toca el alumno.

### 3. El modo espera no mide el tiempo

El cursor esta parado esperando *a esa nota*. La desviacion que se mediria no es
un retraso ritmico: es **lo que el alumno ha tardado en pensar**.

El sintoma, antes de corregirlo, era este marcador real:

```
100% ACIERTO   2/45 NOTAS   +3482 ms TE RETRASAS   1 DE MAS
```

Tres segundos y medio "de retraso" en el modo que existe precisamente para quitar
la prisa. Ademas de ser falso, empuja a correr justo a quien eligio no correr. En
modo espera el acierto se anota como perfecto y la desviacion no entra en la
media; en modo seguir se acumula como siempre. Hay una prueba para cada mitad.

### 4. Las ventanas se ensanchan al bajar la velocidad

```ts
DEFAULT_TIMING_WINDOWS = { perfectMs: 50, greatMs: 90, goodMs: 150, missMs: 250 }
```

A 0,5× hay el doble de margen. Es deliberado: **el objetivo es practicar, no
afinar el cronometro**. Quien estudia a media velocidad esta aprendiendo el
movimiento, y exigirle la misma precision absoluta que a velocidad real convierte
el estudio en una pelea con el marcador.

Los 50 ms de "perfecto" no son arbitrarios: es el orden del umbral por debajo del
cual dos sucesos se perciben como simultaneos.

## La latencia se mide, no se adivina

La cadena desde que la cuerda vibra hasta que el motor se entera suma: el buffer
del microfono, la ventana de analisis (~83 ms con N=4096), el hilo de audio del
sistema y el hilo de JavaScript. Con MIDI es mucho menos, pero no es cero.

La pantalla de calibracion la **mide**: pide tocar al pulso de un metronomo y
toma la **mediana** de las desviaciones —mediana y no media, porque una nota mal
tocada no debe mover la calibracion— y descarta las muestras alejadas mas de 150
ms, que son errores del usuario y no latencia.

Y se compensa **restandola de la marca de tiempo** de cada nota, no ensanchando
las ventanas. Ensancharlas haria el juicio mas laxo para todo; restarla lo deja
igual de estricto y bien centrado.

## El acompañamiento

Cuando se practica una mano, la otra la toca la app, para que la pieza siga
sonando entera. Dos detalles:

- Se programa **por adelantado** contra el reloj de audio, con un horizonte de
  0,2 s. Programarlo desde el bucle de dibujo lo haria arrastrarse justo cuando
  hay muchas notas en pantalla, que es cuando mas se nota.
- Una nota **tactil** suena; una de MIDI o de microfono **no**. El piano del
  alumno ya ha sonado, y doblarla produce un eco desagradable.

## La cuenta atras

El tiempo de cancion empieza **en negativo**: cuatro pulsos a 100 bpm son −2,4 s.

Al probar la app en el navegador, pulsar "Tocar" parecia no hacer nada durante dos
segundos y medio, y la primera nota pillaba a contratiempo. El motor estaba
correcto; lo que faltaba era decirlo. Ahora suena el metronomo —con acento en el
pulso que da entrada— y se ve la cuenta en pantalla.

## Que se comprueba

Las pruebas simulan sesiones completas, sin pantalla ni audio:

| Caso | Que tiene que pasar |
| --- | --- |
| Esperar seis segundos simulados | El cursor **no se mueve** |
| Nota equivocada | No avanza, se cuenta como sobrante |
| Acorde a medias | Sigue esperando |
| Acorde completo, en cualquier orden | Avanza |
| Octava equivocada | No vale |
| Nota adelantada 80 ms | Cuenta cuando el evento se arma |
| Confianza 0,3 | Ni acierto ni sobrante |
| Acierto en modo espera | Perfecto, y la media de desviacion sigue en 0 |
| Acierto tarde en modo seguir | Se acumula la desviacion |
| Bucle de seccion | Vuelve al principio de la seccion |
| Velocidad 0,25× | Las ventanas se ensanchan ×4 |
