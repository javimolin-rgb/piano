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

Mismo fundamento, presupuesto distinto: hay que contestar mientras el alumno
toca. Durante un tiempo este detector uso una FFT de ventana fija, y cuando por
fin se midio tecla por tecla resulto que no servia.

### Lo que la FFT no podia hacer

| | Teclas solas acertadas | Pares de semitonos contiguos |
| --- | --- | --- |
| FFT, N=4096 | 13 de 88 | 19 de 87 |
| CQT | **72 de 88** | **71 de 87** |

Y los 16 que siguen fallando son exactamente la zona ciega de la ventana (MIDI
21-36), no un error: **por encima del piso no hay ni una equivocacion**.

El motivo es geometrico. El lobulo principal de una ventana de Hann de 4096
muestras a 44,1 kHz mide +-21,5 Hz, y un semitono en Do4 mide 15,6. Una nota
sola mancha a sus dos vecinas mas de lo que las separa: la informacion para
distinguirlas ya no esta en el espectro, y ningun umbral la recupera.

Alargar la ventana tampoco. Se midio, y **empeora**:

| N | 4096 | 8192 | 16384 | 32768 |
| --- | --- | --- | --- | --- |
| Teclas acertadas | 13/88 | 9/88 | 5/88 | 1/88 |

Una ventana fija larga da una resolucion temporal pesima en el agudo a la vez
que sigue sin dar la suficiente en el grave. La CQT no tiene ese problema
porque le da a cada bin su propia ventana, y es la misma que usa el servicio de
transcripcion -- mismo Q, mismo tope, mismo piso de 69 Hz -- a proposito: un
algoritmo medido, no dos.

### El umbral que rechazaba notas de verdad

El criterio de faldon espectral valia 0,9, heredado del modelo sobre FFT. Eso
rechazaba pares **reales**: dos semitonos que difieren un 14 %, cosa corriente,
no pasaban. Medido sobre los bins estrechos de la CQT:

| | Fuerza de la nota mas floja respecto de la otra |
| --- | --- |
| Faldon de una nota sola | como mucho **1,4 %** |
| Par de semitonos real | nunca menos del **98 %** |

Dos ordenes de magnitud entre una cosa y la otra. El optimo esta en **0,12**, y
ademas deja sitio para que una de las dos notas suene ocho veces mas floja.

El servicio de transcripcion usa 0,9 para esto mismo, y la diferencia es
deliberada: alli se analiza la grabacion entera, apagados incluidos, y al
soltar una tecla la nota cambia de amplitud dentro de la ventana -- modular una
sinusoide es ensancharla -- asi que el faldon llega al 60 % del pico durante
unos 100 ms. Aqui solo se analiza la ventana del ataque, donde eso no pasa.
Cada uno esta en su optimo medido; traer uno al otro empeora los dos.

### Dos pasadas por ataque

El atomo de la CQT de un Do5 dura 98 ms; el de un La2, 467. No se puede esperar
a lo segundo para contestar a lo primero. Medido tecla por tecla, hace falta
**el 0,75 del atomo** para identificar bien, y esa fraccion es casi constante en
todo el teclado.

| Pasada | Cuando | Que resuelve |
| --- | --- | --- |
| Primera | 160 ms tras el ataque | De la mitad del teclado para arriba |
| Segunda | 600 ms tras el ataque | El grave, si la primera lo dejo pendiente |

Si llega otro ataque antes de que a uno le toque su pasada, se resuelve
mirando la ventana que termina **justo antes** del ataque nuevo: contiene la
nota anterior entera y nada de la siguiente. Eso es lo que permite seguir un
trino a 0,14 s por nota.

### La octava simultanea, y lo que no se pudo

Dos notas a una octava no son separables en un fotograma estatico: el segundo
parcial de la de abajo cae exactamente donde esta el fundamental de la de
arriba. Se midieron tres vias y ninguna separa:

| Via | Resultado |
| --- | --- |
| Residuo en el fundamental | Octavas reales 0,063-0,444; fantasmas 0,039-0,096. Se solapan |
| Observado contra predicho | Reales 1,00-1,69; fantasmas 1,00-1,20, con la mediana **mas alta** |
| Ajuste conjunto no negativo | Recupera dos octavas e inventa un Do3 en un Do mayor llano |

No es cuestion de afinar un umbral: la informacion no esta ahi. Donde si esta
es en el **ataque**. Analizando la energia incremental -- lo que ha aparecido
desde justo antes del golpe -- una nota nueva se oye por encima de otra que ya
sonaba, octava incluida, 6 de 6 medido. Y es justo la pregunta que le interesa
al modo espera: no que esta sonando, sino que acaba de tocar el alumno.

### Cuatro fallos en la deteccion de ataques

Ninguno se veia sin medir:

| Sintoma | Causa |
| --- | --- |
| Una nota en 0,30 s se detectaba en 0,68 | El flujo solo se pasaba al detector por encima del umbral de ruido, asi que en silencio no acumulaba historia y la mediana subia con la primera nota |
| Con fftSize 8192 no se detectaba **ningun** ataque | La ventana de la mediana era un numero fijo de fotogramas, pero la subida de un ataque dura lo que dure la FFT. Con 4096 funcionaba por un fotograma de margen |
| Un acorde sostenido generaba seis ataques fantasma al caer | La mediana se hunde con la energia y cualquier batido entre parciales la supera. Se exige ademas una fraccion del pico de flujo reciente |
| Cada nota producia dos detecciones | La prueba anterior pasaba porque la segunda caia dentro de la tolerancia |

### Latencias, que son dos y no una

| | |
| --- | --- |
| Latencia de fechado | **58 ms**: media ventana mas un fotograma |
| Retardo de identificacion | **160 ms** en la primera pasada, 600 en la segunda |

Son cosas distintas y conviene no sumarlas. La primera es cuanto se equivoca la
marca de tiempo; la segunda, cuanto tarda la app en enterarse. La marca ya se
corrige al detectar el ataque, asi que sumarle el retardo de identificacion
adelantaria todas las notas 160 ms. Lo que se compensa con la calibracion es la
primera; la segunda solo se nota en cuanto tarda en encenderse la tecla en
pantalla.

Y el microfono se abre con los tres procesados del navegador **desactivados**:

```js
echoCancellation: false,   // pensada para la voz; se come los armonicos
noiseSuppression: false,   // idem
autoGainControl: false,    // falsea la dinamica, y con ella la velocidad
```

### De punta a punta

| Caso | Resultado |
| --- | --- |
| Una nota | 0,30 s -> [60] |
| Escala de cinco | cada una, en su momento |
| Semitonos seguidos | 64, 65, 66, sin confundir vecinas |
| Acorde | 0,30 s -> [60, 64, 67], un solo ataque |
| Aguda (Do6) y grave (La2) | cada una, la grave en la segunda pasada |
| Trino a 0,14 s por nota | 72, 74, 72, 74 |
| Ruido blanco puro | ninguna nota |

Siete de siete. Antes de la CQT, cero de siete.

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


---

## 9. Transcribir sin servidor

El servicio de Python vive en `127.0.0.1`, y en un iPad no hay ningun
127.0.0.1: la app instalada en la pantalla de inicio no tiene detras ningun
servidor. Sin algo que lo supla, importar una cancion -- lo primero que hace
quien abre la app -- solo funcionaria en el portatil de quien la escribio.

Asi que el mismo algoritmo esta portado a TypeScript en `packages/dsp`: misma
CQT, misma saliencia explicada con sus cuatro criterios, misma regla de
decodificacion. No es una version descafeinada; es el modelo espectral del
servicio compilado a otra maquina. Una cancion de cinco segundos se resuelve en
0,7, y el trabajo se trocea para no congelar la pantalla.

Portarlo destapo cinco defectos que el servicio tambien tenia, y que ahora
estan arreglados en los dos sitios:

| Defecto | Sintoma | Arreglo |
| --- | --- | --- |
| El criterio de tonalidad descarta el ataque | El martillo es ruido de banda ancha durante 20 ms: la concentracion cae a 14 frente a un umbral de 20. La saliencia caia a cero en mitad de la subida y **cada acorde se detectaba dos veces**, 140 ms aparte | Un fotograma rodeado de musica no es ruido, por repartida que tenga la energia: se analiza igual. El criterio sigue filtrando lo que debe, que es ruido **sostenido** |
| Agujeros de un fotograma | La cancelacion resuelve cada fotograma por su cuenta, y en uno suelto acepta una octava inferior fantasma que explica la nota real como parcial suyo. El Do4 de un acorde desaparecia a los 0,383 s y volvia a los 0,395 | Mediana de tres fotogramas. Una nota no deja de sonar 11 ms para volver |
| Fantasmas de octava | El fundamental de la de arriba cae donde el segundo parcial de la de abajo | Se exige subida de energia **cruda** en el ataque: lo que no trae energia nueva no lo ha puesto un martillo |
| Rama de permanencia lineal | Una sigmoide lineal no cubre los 48 dB de un piano. Con melodia forte y acompanamiento piano -- la textura mas corriente que hay -- **desaparecia la mano izquierda entera** | En decibelios, con 20 dB de anchura |
| Rama de ataques solo absoluta | El repique de un bajo flojo bajo una melodia fuerte no alcanza nunca el umbral, porque el ataque de la melodia vale cien veces mas | Se mide la subida de dos maneras y vale cualquiera: la absoluta reconoce la primera nota de una frase, que nace del silencio; la relativa al nivel previo reconoce el repique |

Medidos los dos con **las mismas ondas** -- 16 casos sintetizados una vez y
escritos a disco, leidos por ambos, 82 notas:

| | Halladas | De mas |
| --- | --- | --- |
| Servicio, antes | 72/82 | 1 |
| Servicio, ahora | **78/82** | 1 |
| Navegador | **77/82** | 1 |

Ni uno de los dos inventa una sola nota a partir de ruido blanco ni de
silencio.
