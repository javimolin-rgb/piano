# 03 — Deteccion de notas

> *«los parametros que utiliza para detectar a que nota corresponde cada una (muy
> importante la precision)»*

Este es el documento central. Hay **dos** detectores, con exigencias distintas, y
conviene no confundirlos:

| | Offline (`services/transcription`) | En vivo (`packages/dsp`) |
| --- | --- | --- |
| Para que | Transcribir la cancion una vez | Oir al alumno mientras toca |
| Cuanto puede tardar | Un minuto por cancion | 20 ms por bloque |
| Que ve | La grabacion entera, pasado y futuro | Solo lo que ya sono |
| Que falla si se equivoca | El tutorial sale mal | El modo espera no avanza |

Comparten la fisica y la mayor parte de los parametros. Cambia el presupuesto.

---

## 1. Por que cents y no hercios

Es la decision de la que cuelga todo lo demas.

> A 55 Hz (La1) un semitono son **3,3 Hz**. A 3520 Hz (La7) son **209 Hz**.

Una tolerancia en hercios o es absurdamente estrecha en el agudo o deja pasar
tres teclas en el grave. En cents —centesimas de semitono— la tolerancia es
constante en todo el teclado:

```
cents = 1200 · log₂(f / f_ref)
```

**Tolerancia base: ±35 cents.** Un tercio de semitono. Lo bastante ancha para un
piano desafinado o con afinacion estirada, lo bastante estrecha para no confundir
nunca dos teclas contiguas.

## 2. La cuerda de un piano no es ideal

Una cuerda ideal pone su parcial k en `k·f0`. Una cuerda real tiene rigidez, y
los parciales se van hacia arriba:

```
f_k = k · f0 · √(1 + B·k²)        B ≈ 2·10⁻⁴
```

Con B = 2·10⁻⁴, el octavo parcial de un Do4 no esta en `8·f0` sino un **4,4 %**
mas arriba, que son 75 cents: mas de medio semitono. Buscar los parciales donde
una cuerda ideal los pondria es no encontrarlos.

De ahi sale otro parametro: **la tolerancia de busqueda se ensancha con k**,
exactamente lo que la formula predice. Es mas estrecha para el fundamental, que
es la evidencia mas fiable, y mas ancha para los parciales altos, que es donde la
inarmonicidad acumula.

## 3. La CQT, y su unico defecto

Una FFT reparte sus bins linealmente en frecuencia, que es justo lo contrario de
lo que necesita la musica: entre Do1 y Do#1 hay 2 Hz y entre Do7 y Do#7 hay 125.
La **transformada de Q constante** reparte los bins geometricamente, de modo que
cada semitono ocupa el mismo numero de bins en todo el teclado.

| Parametro | Valor | Por que |
| --- | --- | --- |
| Bins por octava | **36** | Tres por semitono: permite ver un piano desafinado 20 cents sin confundir la tecla |
| Q | **51,4** | `1/(2^(1/36) − 1)`, el valor que hace que cada bin cubra justo un bin |
| Colapso a teclas | **maximo** de los 3 sub-bins | **No la media**: si el piano esta 20 cents bajo, la energia cae en el bin lateral y promediar la diluiria con dos bins vacios |
| Nucleo | Disperso (CSR), 0,98 % no nulo | Cada bin solo toca las frecuencias cercanas a la suya |
| Umbral de dispersion | **relativo** | Uno absoluto habria puesto a cero el agudo entero, cuyas amplitudes son ordenes de magnitud menores |

### El tope de ventana, y la zona ciega que deja

El bin mas grave pide una ventana de unas 41.000 muestras —casi dos segundos— lo
que obligaria a una FFT de 65536 puntos por fotograma. Se limita a **16384**.

La consecuencia hay que decirla: **los bins por debajo de 69 Hz (Do#2, MIDI 37)
valen cero por construccion**, no por silencio. Las 16 teclas mas graves se
informan una octava alta.

Vale la pena dejar constancia de un camino que no era. Cuando aparecieron notas
graves inventadas, la primera sospecha fue este tope: sin fundamental medible, el
filtro contra subarmonicas se queda sin su mejor criterio. Se subio el tope a
65536 y se midio:

| `max_window` | Coste por 5 s de audio | Piso | Teclas sueltas mal (21-60) |
| --- | --- | --- | --- |
| **16384** | **0,11 s** | 69 Hz | **16** (exactamente las de la zona ciega) |
| 32768 | 0,20 s | 35 Hz | 23 |
| 65536 | 0,46 s | 17 Hz | 26 |

No solo no arreglaba nada: empeoraba. La ventana larga destroza la resolucion
temporal, y el transitorio de ataque contamina todos los fotogramas de la nota.
**La causa de los fantasmas era otra** —ver §5— y, una vez corregida, 16384
acierta en todo menos en su zona ciega documentada.

## 4. La regla de decodificacion

Se sigue la de *Onsets and Frames* (Hawthorne y otros, ISMIR 2018). El modelo
produce tres matrices de tiempo × 88 teclas:

```
onset[t,p]      ¿nace una nota aqui?
frame[t,p]      ¿sigue sonando?
velocity[t,p]   ¿con cuanta fuerza nacio?
```

> **Una nota nace solo donde dispara el ataque, y vive mientras el sostenimiento
> la mantenga.**

Las dos ramas hacen falta. Solo con `frame`, una nota repetida se lee como una
sola nota larga. Solo con `onset`, no se sabe cuando termina ninguna.

| Umbral | Valor |
| --- | --- |
| `onset_threshold` | 0,5 |
| `frame_threshold` | 0,4 |
| `min_duration_sec` | 0,045 |
| `min_confidence` | 0,25 |

El sostenimiento va **mas bajo** que el ataque a proposito: un umbral alto
recortaria las colas y dejaria todas las notas cortas.

---

## 5. Los cuatro criterios que de verdad dan la precision

Todo lo anterior es estandar. Lo que sigue salio de **medir**, de mirar por que
aparecia cada nota falsa, y es donde esta la precision real.

### 5.1 El suelo absoluto de audibilidad

**El unico criterio absoluto del modelo.**

Todo el resto del criterio es relativo al fotograma: se toma el pico y se aceptan
las candidatas que no esten demasiado por debajo. En un fotograma con musica
funciona. En uno practicamente mudo —el silencio inicial, el hueco entre dos
frases, la cola ya extinguida— el "pico" es ruido de fondo, y **medido contra si
mismo el ruido sale sobresaliente**.

El sintoma era inconfundible una vez visto: notas graves inventadas, con
confianza 0,95 y **velocidad 1**. Velocidad 1 es el fondo del rango dinamico, 48
dB por debajo de todo lo demas de la pieza.

```
referencia  = percentil 99,9 de la energia por tecla de toda la grabacion
suelo       = referencia / 400        (unos 52 dB por debajo)
```

Cincuenta y dos decibelios es mas de lo que separa un pianissimo de un
fortissimo en un piano real, asi que ninguna nota tocada cae por debajo y el
ruido no llega.

### 5.2 La prueba de tonalidad

El suelo anterior se mide contra el nivel de la propia grabacion, y eso deja un
hueco: **en una grabacion que es toda ruido, el ruido es su propia referencia**.
Hicieron falta 30 notas inventadas a partir de ruido blanco para verlo.

Lo que distingue una nota del ruido no es el nivel sino la **concentracion**. Una
nota concentra su energia en unas pocas teclas —su fundamental y sus parciales— y
deja el resto vacio; el ruido la reparte entre las 88. Medido como pico/mediana:

| Señal | pico / mediana |
| --- | --- |
| Ruido blanco | 4,0 |
| Ruido fuerte | 4,1 |
| Nota + ruido | 112 |
| Acorde | 167 |
| Nota sola | 796 |

Mas de un orden de magnitud de separacion. El umbral se pone en **20**, holgado
por los dos lados. Es la entropia espectral de toda la vida, calculada con el
estadistico mas barato que sirve.

### 5.3 El filtro de faldon espectral

En los bordes de una nota —y sobre todo **al soltar la tecla**— los dos semitonos
vecinos llegan al **60 % del pico**. No es un fallo del modelo: la nota cambia de
amplitud dentro de la ventana de analisis, y modular una sinusoide es
ensancharla.

Medido en fuerza, un faldon no se distingue de una segunda menor real. Asi que no
se mide la fuerza, **se mide la forma**:

```
t = 1,55 s   (la nota se solto en 1,5)
  tecla 46: 18,4
  tecla 47: 59,7   ← faldon
  tecla 48: 98,5   ← la nota
  tecla 49: 61,0   ← faldon
  tecla 50: 20,2
```

Un faldon es **monotono**: baja segun se aleja del pico, porque es un unico
maximo ensanchado. Dos notas tocadas a la vez dan **dos maximos**, cada uno
sostenido por sus propios parciales. El criterio queda:

> Una candidata se descarta si su energia es menor que **0,9 veces** la de un bin
> contiguo.

El margen del 10 % deja pasar un cluster cromatico real, donde las dos notas rara
vez suenan exactamente igual de fuerte, y no deja pasar un faldon, que esta muy
por debajo. Hay una prueba dedicada —`test_segunda_menor_sobrevive`— que es el
contrapeso: comprueba que el filtro no se lleva por delante lo que debe conservar.

### 5.4 El fundamental se exige, no se sugiere

El fantasma clasico: suena un Do4 y la saliencia del **Do3** tambien se dispara,
porque el 2º parcial del Do3 es exactamente el Do4, el 4º es el Do5, y asi todos
los pares. Visto desde la serie armonica, el Do3 "explica" cuanto suena sin
aportar nada.

La primera version pedia evidencia en el fundamental **o** en los parciales
impares, el 3º (+19 semitonos) y el 5º (+28), razonando que una octava por encima
no puede explicarlos. El razonamiento es correcto para una nota sola y **se rompe
en cuanto hay un acorde**: en Do mayor, el 3er parcial del Do3 fantasma cae justo
sobre el **Sol4 realmente tocado**. El fantasma pasaba el filtro con evidencia
prestada.

Lo que lo decide es un hecho fisico sin excepciones:

> **Los parciales solo suben.** El fundamental de una nota no puede ser el parcial
> de ninguna nota mas aguda, asi que la energia en su propio bin es, por
> construccion, evidencia que ninguna nota ya aceptada puede haber puesto ahi.

Asi que el fundamental se exige. Solo por debajo del piso de la CQT, donde su bin
vale cero por construccion, se recurre a los parciales impares, y ahi se exigen
**los dos a la vez**: con uno bastaba una coincidencia, con los dos hace falta que
el acorde conspire en dos sitios independientes.

### 5.5 Y uno que recupera notas en vez de quitarlas

Las dos ramas no cruzan su umbral a la vez. **El ataque es una derivada y culmina
a mitad de la subida**, cuando el nivel todavia no ha llegado:

```
t = 0,31 s   ataque = 0,72 ✓   sostenimiento = 0,25 ✗
t = 0,34 s   ataque = 0,21     sostenimiento = 0,56 ✓
```

Tomando el ataque al pie de la letra, la nota nacia en el fotograma donde el
sostenimiento valia 0,25 y moria ahi mismo, con duracion cero, descartada por
`min_duration_sec`. Se notaba justo donde mas molesta: **en la primera nota de
cada frase**, la unica que no tiene otra sonando que le levante el nivel de
partida. En una escala de ocho notas se detectaban siete.

Se concede un margen de **60 ms** para que el sostenimiento confirme la nota. Si
aparece, la nota es buena y **se fecha en el ataque**, que es donde el oido la
situa y lo que tiene que cuadrar con la rejilla al cuantizar. Si no aparece, el
ataque no tenia cuerpo detras y se descarta, que es como se siguen filtrando los
golpes y los chasquidos.

---

## 6. La cancelacion iterativa

El procedimiento que junta todo lo anterior, por fotograma:

```
repetir hasta 10 veces:
    saliencia  = Σ_k  peso(k) · energia[tecla + offset(k)]
    candidata  = la tecla mas saliente que quede
    si candidata < 0,18 · primer_pico      → parar
    si es faldon de un vecino              → descartar
    si no tiene fundamental propio         → descartar
    aceptar, y restar su huella de la energia
```

La resta usa una **ganancia estimada con la mediana**, y esa eleccion es la que
permite que una octava realmente tocada sobreviva: en Do4 + Do5, los parciales
impares del Do4 son suyos y solo suyos, son mayoria, la mediana se ajusta a ellos,
y **el excedente que queda en los pares delata al Do5**. Con una media, el Do5
arrastraria la estimacion y el Do4 se restaria de mas, borrandolo.

---

## 7. El detector en vivo

Mismo fundamento, presupuesto distinto. Tres tensiones que no se pueden
satisfacer a la vez:

| | Valor con N=4096 a 44,1 kHz | Tension |
| --- | --- | --- |
| Resolucion | 10,8 Hz | Insuficiente en La0, donde un semitono son 1,6 Hz |
| Latencia | 93 ms | Cada duplicacion de N la duplica |
| Salto | 11,6 ms | Mas fino que la ventana "perfecta" de 50 ms, asi que no es el cuello de botella |

Se resuelven asi:

- **El analisis de altura se dispara en el ataque**, no en cada fotograma. Un
  ataque es un suceso raro; analizar siempre seria gastar CPU en silencio.
- **La marca de tiempo se corrige hacia atras** media ventana, porque el ataque
  ocurrio antes de que la ventana terminara de verlo.
- Lo que queda —unos **83 ms** de latencia intrinseca mas lo que añada el sistema—
  **se mide y se compensa**, no se adivina: ver la pantalla de calibracion.
- La latencia se compensa **restandola de la marca de tiempo**, no ensanchando las
  ventanas. Ensancharlas haria el juicio mas laxo; restarla lo deja igual de
  estricto pero bien centrado.

Y el microfono se abre con los tres procesados del navegador **desactivados**:

```js
echoCancellation: false,   // pensada para la voz; se come los armonicos
noiseSuppression: false,   // idem
autoGainControl: false,    // falsea la dinamica, y con ella la velocidad
```

---

## 8. Lo que se midio

Once casos sinteticos, 64 notas: melodias, acordes, escalas, cadencias, texturas
a dos manos y pasajes rapidos.

| | |
| --- | --- |
| Notas inventadas | **0** |
| Notas perdidas | **0** |
| Error de ataque medio | 4-9 ms |
| Error de ataque maximo | 21 ms |

Los 21 ms peores quedan holgadamente por debajo de los 50 ms que el motor
considera un acierto perfecto: **el margen se lo lleva entero el alumno, no el
transcriptor**.

Las pruebas sintetizan con serie armonica, inarmonicidad, decaimiento por parcial
**y rampa de apagado**. Ese ultimo detalle no es cosmetico: mientras el
sintetizador de pruebas cortaba la nota en seco, el escalon repartia energia por
todo el espectro y las pruebas acusaban al modelo de unos fantasmas que fabricaba
la propia prueba.

## 9. Limites conocidos

- **Las 16 teclas mas graves (La0 a Do2) se informan una octava alta.** No es
  distinguible: quien toca Do2 y quien toca Do3 dejan la misma huella por encima
  del piso de la CQT, asi que no hay informacion con la que acertar. Lo resuelve
  el modelo entrenado, que aprende el grave por el patron de armonicos en vez de
  exigir el fundamental. Hay una prueba que fija el comportamiento por escrito
  para que se vea si cambia.
- **El modelo por defecto es una linea base de procesado de señal.** Se confunde
  con notas enmascaradas en mezclas densas y alarga las notas con el pedal
  pisado.
- **`OnsetsAndFramesModel` no trae pesos** y falla diciendolo, en vez de
  degradarse en silencio.
