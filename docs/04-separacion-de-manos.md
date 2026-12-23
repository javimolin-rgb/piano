# 04 — Separacion de manos

> *«como divide inteligentemente las notas de cada mano»*

## El problema no es exponencial

A primera vista, repartir n notas entre dos manos son 2^n posibilidades. Para una
pieza de mil notas eso es inabordable.

Pero hay un hecho musical que lo cambia todo: **las manos casi nunca se cruzan**.
Dentro de un evento, un reparto sin cruce queda definido por **un unico numero**:
cuantas notas, contadas de grave a agudo, van a la izquierda.

```
evento [48, 55, 64, 67]

corte 0:  izquierda []              derecha [48,55,64,67]
corte 1:  izquierda [48]            derecha [55,64,67]
corte 2:  izquierda [48,55]         derecha [64,67]      ← lo normal
corte 3:  izquierda [48,55,64]      derecha [67]
corte 4:  izquierda [48,55,64,67]   derecha []
```

Un evento de n notas tiene **n+1** candidatos, no 2^n. Encadenarlos a lo largo de
la pieza es un Viterbi: coste lineal en el numero de eventos y cuadratico en las
notas de uno solo, que son pocas.

El cruce de manos existe en el repertorio y esta renunciado a sabiendas. Es raro,
y el precio de contemplarlo —volver al espacio exponencial— no compensa para una
app de aprendizaje.

## Los seis terminos del coste

```ts
DEFAULT_HAND_OPTIONS = {
  comfortableSpan: 12,            // una octava
  maxSpan: 16,
  spanWeight: 6,
  movementWeight: 1.0,
  tessituraWeight: 0.35,
  crossingWeight: 4,
  balanceWeight: 0.25,
  chordWindowSec: 0.05,
  movementTimeConstantSec: 0.35,
  handoverWeight: 0.6,
}
```

### 1. Apertura

Cuadratico mas alla de una octava comoda. Cuadratico y no lineal porque la
incomodidad de abrir la mano no crece de forma uniforme: de octava a novena se
nota poco, de decima a undecima mucho, y mas alla de `maxSpan` sencillamente no
se llega.

### 2. Movimiento

```
coste = peso · (Δoctavas)² · urgencia      urgencia = 1 / (1 + Δt/τ)
```

El factor de urgencia es lo que hace que el modelo entienda de musica y no solo
de geometria: **moverse rapido cuesta, moverse con tiempo no**. Un salto de dos
octavas en una semicorchea es una acrobacia; el mismo salto despues de un
silencio de dos compases no cuesta nada. Con τ = 0,35 s, un salto inmediato
cuesta el total y uno tras un segundo de pausa cuesta una cuarta parte.

### 3. Tessitura

Un sesgo suave hacia el lado que le toca a cada mano. Suave —peso 0,35, el mas
bajo de los seis— porque es una preferencia, no una regla: la mano derecha baja
al grave constantemente y no pasa nada.

### 4. Cruce

Penalizacion fuerte (peso 4) cuando la nota mas grave de la derecha queda por
debajo de la mas aguda de la izquierda.

### 5. Equilibrio

Un empujon leve para que las dos manos tengan algo que hacer. Lo justo para
romper empates, no para forzar repartos antimusicales.

### 6. Traspaso

Se cobra solo cuando el evento anterior uso **exactamente la otra** mano. Es el
termino que mas trabajo costo, y tiene su propia historia abajo.

## El punto de corte adaptativo

El error facil es partir por el Do central. No funciona: una pieza escrita entera
en el registro agudo acabaria entera en la mano derecha, con la izquierda parada.

El corte es la **mediana de las alturas ponderada por duracion**. Ponderada por
duracion, no por numero de ataques, porque es lo que distingue una nota
estructural de un adorno: una blanca del bajo pesa el doble que dos corcheas de
paso, que es exactamente su importancia musical.

## Dos errores que costaron encontrar

### El trellis vivia fuera de la funcion

`const columns: Cell[][] = []` estaba declarado a nivel de modulo. La primera
llamada funcionaba y **todas las siguientes quedaban contaminadas** por el
trellis de la anterior. Una prueba comprueba ahora lo obvio: que dos llamadas con
la misma entrada dan el mismo resultado.

### La mano ociosa se teletransportaba

Sintoma: una melodia a una sola voz se repartia entre las dos manos, alternando.

La causa eran dos decisiones razonables que juntas se estropeaban. El sesgo de
tessitura empujaba cada nota hacia su lado, y existia un `decay()` que acercaba
la mano parada a una posicion neutra. Resultado: la mano ociosa estaba siempre
"cerca de todo", asi que entrar le costaba casi nada, y el reparto alternaba.

Se quito el `decay()` entero —el factor de urgencia `1/(1+Δt/τ)` ya hace barata
una reentrada despues de una pausa, sin necesidad de mover la mano por arte de
magia— y se añadio el termino de traspaso.

Hubo que comprobar que la cura no era peor: en una textura de bajo mas melodia,
donde el reparto a dos manos es el correcto, el coste de hacerlo con una sola
mano (≈2,3 por movimiento) sigue muy por encima de la penalizacion de traspaso
(0,6). El termino rompe el aleteo sin impedir el reparto legitimo.

## Que se comprueba

| Caso | Que tiene que pasar |
| --- | --- |
| Bajo + melodia | Dos manos, cada una con lo suyo |
| Acorde abierto | Se parte por donde la apertura lo permite |
| Melodia monofonica | **Una sola mano**, sin alternar |
| Pieza en registro agudo | El corte sube; la izquierda no se queda vacia |
| Dos llamadas iguales | Mismo resultado (la funcion es pura) |
