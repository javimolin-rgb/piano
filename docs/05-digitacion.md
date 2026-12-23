# 05 — Digitacion

La digitacion automatica esta anunciada en Songscription, el producto hermano,
pero su algoritmo no es publico. Lo que hay aqui es una implementacion del modelo
academico de referencia, no una reconstruccion del suyo.

> **Parncutt, R., Sloboda, J. A., Clarke, E. F., Raekallio, M. y Desain, P.
> (1997).** *An Ergonomic Model of Keyboard Fingering for Melodic Fragments.*
> Music Perception 14(4), 341-382.

La Tabla 1 esta transcrita literalmente del articulo y las doce reglas estan
implementadas una a una, con sus penalizaciones exactas.

## La Tabla 1

Seis umbrales por cada par de dedos, en semitonos, para la mano derecha con
f < g:

| Par | MinPrac | MinComf | MinRel | MaxRel | MaxComf | MaxPrac |
| --- | --- | --- | --- | --- | --- | --- |
| 1-2 | −5 | −3 | 1 | 5 | 8 | 10 |
| 1-3 | −4 | −2 | 3 | 7 | 10 | 12 |
| 1-4 | −3 | −1 | 5 | 9 | 12 | 14 |
| 1-5 | −1 | 1 | 7 | 10 | 13 | 15 |
| 2-3 | 1 | 1 | 1 | 2 | 3 | 5 |
| 2-4 | 1 | 1 | 3 | 4 | 5 | 7 |
| 2-5 | 2 | 2 | 5 | 6 | 8 | 10 |
| 3-4 | 1 | 1 | 1 | 2 | 2 | 4 |
| 3-5 | 1 | 1 | 3 | 4 | 5 | 7 |
| 4-5 | 1 | 1 | 1 | 2 | 3 | 5 |

Dos reflexiones, tomadas literalmente de la nota al pie del articulo:

- **Par invertido** dentro de la misma mano: se niega y se intercambian Max y
  Min. Asi `MaxPrac(2-1) = −MinPrac(1-2) = 5`.
- **Mano izquierda**: el espejo de la derecha.

Y el caso del mismo dedo dos veces, que la tabla no incluye: la nota al pie dice
que «si estuvieran incluidos, todos los valores correspondientes de la tabla
serian cero». De ahi sale `ZERO_LIMITS`, y no es un detalle menor — ver abajo.

## Las doce reglas

| # | Regla | Penalizacion |
| --- | --- | --- |
| 1 | **Stretch** | 2 pts por semitono mas alla de MaxComf o por debajo de MinComf |
| 2 | **Small-Span** | Por debajo de MinRel: 1 pt/semitono si el par lleva pulgar, 2 si no |
| 3 | **Large-Span** | Por encima de MaxRel: 1 pt/semitono si lleva pulgar, 2 si no |
| 4 | **Position-Change-Count** | 2 pts por cambio completo, 1 por medio |
| 5 | **Position-Change-Size** | Semitonos fuera de la banda comoda |
| 6 | **Weak-Finger** | 1 pt por cada uso del 4 o del 5 |
| 7 | **Three-Four-Five** | 1 pt cuando 3, 4 y 5 aparecen consecutivos en cualquier orden |
| 8 | **Three-to-Four** | 1 pt cada vez que el 3 va seguido del 4 |
| 9 | **Four-on-Black** | 1 pt si 3 y 4 son consecutivos con el 3 en blanca y el 4 en negra |
| 10 | **Thumb-on-Black** | 1 pt pulgar en negra, +2 si la anterior es blanca, +2 si la siguiente lo es |
| 11 | **Five-on-Black** | 0 si las dos vecinas son negras; +2 por cada vecina blanca |
| 12 | **Thumb-Passing** | 1 pt al mismo nivel; 3 pts si la inferior es blanca con dedo que no es pulgar y la superior es negra con pulgar |

Un cambio de posicion es **completo** solo si se dan tres cosas a la vez: el dedo
pivote es el pulgar, la altura intermedia queda entre la primera y la tercera, y
el intervalo 1-3 cae fuera de `[MinPrac, MaxPrac]`.

## El solucionador

Programacion dinamica de **segundo orden**: el estado es el par
`(digitacion anterior, digitacion actual)`, porque las reglas 4, 5 y 7 miran tres
notas seguidas. Los candidatos por evento son como mucho C(5,m) ≤ 10
asignaciones, y se exigen monotonas con la altura.

El coste se reparte en tres sitios, y esa division no es estetica: evita contar
dos veces.

| Donde | Que reglas |
| --- | --- |
| `noteContextCost` | 6, 10, 11 — dependen solo del dedo actual y del **color** de las teclas vecinas, asi que se precalculan |
| `pairContextCost` | 8, 9, 12 — necesitan dos dedos, asi que viven en la transicion |
| `positionChangeCost` | 4, 5 |

`IMPRACTICAL = 1000` es una penalizacion **finita**, no infinita, para que siempre
se devuelva alguna digitacion: una pieza imposible merece la digitacion menos
mala, no un fallo.

## El error mas instructivo

`positionChangeCost` devolvia 0 cuando el mismo dedo tocaba las notas 1 y 3,
porque `spanLimits()` daba `null` para un par de dedos iguales y la funcion se
rendia.

Eso rompia **el ejemplo trabajado del propio articulo**: Do4-Mi4-Sol4 con 2-1-2
debe puntuar 2 + 7 = 9. Y rompia mucho mas de lo que parecia: la escala de cinco
notas salia `1-2-1-2-3`, que ningun profesor enseña.

La correccion fue introducir `ZERO_LIMITS`, exactamente lo que la nota al pie de
la Tabla 1 dice. Con eso:

| | Antes | Despues |
| --- | --- | --- |
| Escala de 5 notas | 1-2-1-2-3 | **1-2-3-4-5** |
| Escala de Do, 8 notas | — | **1-2-3-1-2-3-4-5** |
| Acorde de Do mayor | 1-2-4 | **1-3-5** |

La escala de ocho notas es la digitacion de manual, con el paso del pulgar donde
tiene que estar.

## La unica extension propia

**El articulo cubre fragmentos melodicos, no acordes.** Y en acordes falla de una
forma concreta: tanto `1-3-5` como `1-2-4` puntuan **cero** sobre un Do mayor,
porque ningun umbral de la tabla se viola. Pero todos los metodos de piano
enseñan `1-3-5`.

Lo que falta en el modelo melodico es que en un acorde los dedos se reparten el
estiramiento, y lo que incomoda no es la apertura total sino **su asimetria**:

```
r_i = (altura_{i+1} − altura_i) / (dedo_{i+1} − dedo_i)
coste = desviacion media de r respecto a su media
```

Sobre Do-Mi-Sol, `1-3-5` da r = (2,0 · 1,5) y `1-2-4` da r = (4,0 · 1,5): la
segunda retuerce la mano, con el pulgar y el indice estirados cuatro semitonos
mientras el anular cubre tres con dos dedos de hueco.

Con dos notas solo hay un r, la desviacion es cero y el termino desaparece, asi
que **no altera nada de lo que el articulo si cubre**. Esta marcado como
extension en el codigo y aqui.

## Que se comprueba

La Tabla 2 del articulo esta reproducida **celda por celda**, para los diez pares
de dedos y todos los intervalos, en las dos manos. Es una prueba de regresion
completa de las reglas 1 a 3 y de los convenios de signo.

Un apunte metodologico: `pdftotext` se come una columna por fila —la del
intervalo 0 en los pares con pulgar— asi que la tabla de la prueba se
reconstruyo desde los umbrales de la Tabla 1, que si se leen limpios, y se
contrasto con los valores que el articulo da en prosa.
