# 02 — El recorrido de la transcripcion

De una fuente cualquiera a una cancion lista para practicar. Ocho etapas, y el
orden no es casual: cada una necesita lo que produce la anterior.

```
 1 resolver fuente     ──▶  forma de onda
 2 acondicionar        ──▶  mono, 22050 Hz, normalizado
 3 transcribir         ──▶  notas en segundos        ← la parte cara
 4 tono y tempo        ──▶  rejilla y enarmonia
 5 cuantizar           ──▶  notas en pulsos
 6 agrupar en eventos  ──▶  la unidad del modo espera
 7 manos y digitacion  ──▶  como se toca
 8 secciones y niveles ──▶  como se aprende
```

Las tres primeras son del servicio; de la cuarta en adelante, del cliente.

---

## 1. Resolver la fuente

Dos clases de fuente con propiedades distintas: un archivo que el usuario sube, o
un enlace del que hay que extraer el audio.

El enlace se reconoce **por el host**, no buscando una subcadena en la URL. Es una
diferencia que importa: una URL lleva parametros de consulta que escribe quien
manda el enlace, asi que buscar `"youtube"` dentro del texto daria por bueno
`https://ejemplo.com/?x=youtube.com`.

La descarga vive detras de una interfaz y delega en `yt-dlp`. Cuando no esta, el
servicio **falla diciendolo**. Devolver audio vacio seria peor: una transcripcion
vacia parece un fallo del modelo y manda a quien la lea a mirar al sitio
equivocado.

## 2. Acondicionar

| Decision | Valor | Por que |
| --- | --- | --- |
| Frecuencia | 22050 Hz | El parcial mas agudo que interesa es el Do8 (4186 Hz) y unos pocos armonicos suyos, muy por debajo de los 11025 Hz de Nyquist. Y halla la mitad del coste de cada FFT. |
| Canales | Mono | La informacion de altura esta en los dos canales; sumarlos mejora la relacion señal-ruido. |
| Normalizacion | Por pico, a −1 dBFS | Por pico y **no por sonoridad**: lo que hay que conservar son las diferencias entre un piano y un forte, que son las que alimentan la velocidad de cada nota. Normalizar por sonoridad las aplastaria. El decibelio de margen evita que un reescalado posterior recorte. |

## 3. Transcribir

Esta es la etapa cara y la que decide todo lo demas; tiene su propio documento en
[03 — Deteccion de notas](03-deteccion-de-notas.md). En resumen:

```
audio ──▶ CQT ──▶ energia por tecla ──▶ cancelacion ──▶ posteriorgramas ──▶ notas
          3 bins    colapso por          iterativa      ataque /            regla de
          por       maximo                              sostenimiento /     Onsets and
          semitono                                      velocidad           Frames
```

## 4. Tono y tempo

**El tono no es un adorno.** Decide como se escribe cada tecla negra: la misma
tecla es Fa# en Sol mayor y Solb en Reb mayor. Si la app etiqueta mal las notas,
el alumno aprende mal la pieza y quien sepa leer partitura ve una contradiccion
con lo que tiene delante.

Se estima con el metodo de Krumhansl y Schmuckler: se construye el perfil de las
doce clases de altura **ponderado por duracion** —no por numero de ataques,
porque en un acompañamiento de corcheas repetidas el bajo aparece muchas veces y
define menos la tonalidad que una nota larga de la melodia— y se correlaciona con
los perfiles experimentales de Krumhansl y Kessler (1982) en las doce
transposiciones.

El tempo sale de un banco de peines sobre los ataques. Dos detalles costaron un
error cada uno:

- **La normalizacion.** Dividir la alineacion por el numero de pulsos parecia lo
  natural —evita premiar a un tempo rapido solo por tener mas sitios donde
  acertar— pero se pasa de largo y premia a los lentos: un tempo lento tiene
  pocos pulsos, asi que el cociente crece aunque la mayoria de los ataques caigan
  fuera. Con ataques cada 0,3 s elegia 66,5 bpm, donde son tresillos, por delante
  de 100, donde son corcheas limpias. Se normaliza por la **fuerza total**.
- **La anchura del kernel.** Daba credito parcial hasta medio pulso, es decir,
  *cualquier* ataque puntuaba algo en *cualquier* tempo. Con tanto credito
  repartido, un tempo que reparte el error le gana a otro que lo clava: con
  corcheas a 120 bpm salia elegido 96, donde los ataques no caen en ninguna
  subdivision limpia.

Y una preferencia explicita: una ventana log-gaussiana centrada en **110 bpm**,
porque un pulso de 0,3 s vale igual como 200 bpm que como 100, y sin un criterio
la eleccion es arbitraria.

## 5. Cuantizar

Ajuste **suave**: fuerza 0,85 y tolerancia 0,5.

La fuerza dice cuanto se acerca una nota a la subdivision mas cercana; la
tolerancia, hasta donde se considera que una nota "pertenece" a esa subdivision.
Una nota a medio camino entre dos **se deja donde esta**: moverla seria
inventarse el ritmo, y el rubato de una interpretacion de verdad es musica, no
error.

La rejilla se elige con una penalizacion por complejidad de `√(1/grid)·0,08`, para
que la subdivision mas fina no gane siempre por el simple hecho de explicar mas.

## 6. Agrupar en eventos

Las notas que suenan a la vez forman un **evento**, que es la unidad por la que
avanza el modo espera.

El detalle que importa: cada evento se ancla en su **primer** ataque, con una
ventana de 50 ms. Si se anclara en el ultimo, un arpegio rapido se encadenaria —
cada nota dentro de la ventana de la anterior— hasta formar un acorde gigante que
el alumno tendria que tocar entero de golpe.

## 7. Manos y digitacion

Ver [04 — Separacion de manos](04-separacion-de-manos.md) y
[05 — Digitacion](05-digitacion.md). El orden es obligatorio: la digitacion se
calcula **por mano**, asi que primero hay que saber que nota es de quien.

## 8. Secciones y niveles

Las secciones salen de una programacion dinamica sobre las lineas de compas, que
minimiza `penalizacion de longitud − bonificacion por silencio − bonificacion por
hipermetro`. Busca trozos de unos 4 compases que empiecen despues de un silencio y
caigan en multiplos de 8, 4 o 2 compases, que es como esta escrita la musica.

Los tres niveles de dificultad se generan quitando voces, nunca transportando
semitonos:

| Nivel | Que deja |
| --- | --- |
| Facil | La voz superior de la derecha y la inferior de la izquierda |
| Intermedio | Añade la segunda voz mas informativa: primero la tercera, luego la septima |
| Original | Todo |

Y una regla que no se salta nunca: **un evento no se queda vacio**. Si lo hiciera,
el modo espera se colgaria esperando una nota que no va a pedir jamas.

Cuando hay que mover una nota para que quepa en el rango, se mueve **octavas
enteras**. Un semitono cambiaria la tonalidad, y con ella la enarmonia, las teclas
negras y por tanto la digitacion.
