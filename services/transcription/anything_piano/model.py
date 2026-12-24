"""Modelos de transcripcion y su interfaz comun.

La forma de la salida
---------------------
Todos los modelos de transcripcion de piano que funcionan bien comparten la
misma forma de salida, la que popularizo Onsets and Frames (Hawthorne et al.,
ISMIR 2018): tres matrices de (fotogramas x 88 teclas),

    onset[t, p]     probabilidad de que la tecla p *empiece* en el fotograma t
    frame[t, p]     probabilidad de que la tecla p *este sonando* en t
    velocity[t, p]  intensidad estimada del ataque

Separar "empieza" de "esta sonando" es lo que hace que el sistema funcione. Con
solo la segunda, dos notas repetidas rapido se funden en una larga, y el pedal
de resonancia convierte una frase entera en un borron. La regla de decodificacion
lo resuelve: una nota solo puede *nacer* donde el detector de ataques lo afirma,
y una vez nacida se mantiene mientras el de permanencia lo sostenga.

Este modulo define esa interfaz y trae dos implementaciones:

- `SpectralBaselineModel`, que la calcula con procesado de senal clasico sobre
  la CQT. No necesita pesos entrenados y por tanto funciona siempre. Es el
  camino por defecto de este repositorio.
- `OnsetsAndFramesModel`, que carga una red entrenada. Es lo que se usaria en
  produccion, y aqui queda documentada su arquitectura y el contrato que tiene
  que cumplir, con una carga que falla de forma explicita si no hay pesos.

Que la interfaz sea la misma es el punto: el pipeline no sabe cual de los dos
esta detras, y cambiar de uno a otro no toca ni una linea del resto.
"""

from __future__ import annotations

from collections.abc import Callable

from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import numpy as np
from scipy import ndimage

from .cqt import CQTKernel
from .schema import PIANO_HIGHEST_MIDI, PIANO_LOWEST_MIDI

N_KEYS = PIANO_HIGHEST_MIDI - PIANO_LOWEST_MIDI + 1


@dataclass(slots=True)
class Posteriorgram:
    """Las tres matrices que describe el modulo, mas el reloj."""

    onset: np.ndarray  # (n_frames, 88) en [0,1]
    frame: np.ndarray  # (n_frames, 88) en [0,1]
    velocity: np.ndarray  # (n_frames, 88) en [0,1]
    frame_rate: float  # fotogramas por segundo
    model_name: str
    #: Energia por tecla **antes** de cancelar nada, si el modelo la expone.
    #:
    #: Es la prueba de que una tecla se ha pulsado de verdad. Una nota fantasma
    #: nacida de la aritmetica de la cancelacion -- tipicamente una octava, cuyo
    #: fundamental cae justo donde esta el segundo parcial de la nota de abajo,
    #: o el ensanchamiento de una linea espectral al soltar la tecla -- no trae
    #: energia nueva consigo: la que tiene ya estaba ahi. Un modelo entrenado no
    #: tiene nada equivalente que ofrecer, asi que es opcional.
    raw: np.ndarray | None = None

    def __post_init__(self) -> None:
        if not (self.onset.shape == self.frame.shape == self.velocity.shape):
            raise ValueError("las tres matrices deben tener la misma forma")
        if self.onset.shape[1] != N_KEYS:
            raise ValueError(f"se esperaban {N_KEYS} teclas, hay {self.onset.shape[1]}")

    @property
    def n_frames(self) -> int:
        return int(self.onset.shape[0])

    def frame_time(self, index: int) -> float:
        """Instante central del fotograma `index`, en segundos."""
        return index / self.frame_rate


class TranscriptionModel(Protocol):
    """Contrato que cumple cualquier modelo de transcripcion."""

    name: str

    def predict(
        self,
        audio: np.ndarray,
        sample_rate: int,
        *,
        progress: Callable[[float], None] | None = None,
    ) -> Posteriorgram:
        """Devuelve los tres posteriorgramas para una senal mono.

        :param progress: fraccion hecha, de 0 a 1, si el modelo sabe decirlo.
        """
        ...


def _sigmoid_over_percentile(values: np.ndarray, percentile: float = 75.0) -> np.ndarray:
    """Comprime a [0,1] una matriz, centrando la sigmoide en un percentil suyo.

    La escala la fija el propio percentil, asi que la pendiente es
    proporcional al nivel de la grabacion y no hay nada que ajustar segun lo
    fuerte que se haya grabado.
    """
    positive = values[values > 0]
    if positive.size == 0:
        return np.zeros_like(values)
    threshold = float(np.percentile(positive, percentile))
    if threshold <= 0:
        return np.zeros_like(values)
    return 1.0 / (1.0 + np.exp(-(values - threshold) / (threshold * 0.3)))


#: Anchura, en decibelios, de la sigmoide de la rama de permanencia.
FRAME_WIDTH_DB = 20.0

#: Fotogramas no tonales que se puentean si estan rodeados de musica. Tres son
#: 35 ms a 86 fps: mas que cualquier transitorio de martillo y mucho menos que
#: el hueco mas corto entre dos notas.
TRANSIENT_BRIDGE_FRAMES = 3


class SpectralBaselineModel:
    """Transcriptor por procesado de senal, sin pesos entrenados.

    Produce los mismos tres posteriorgramas que la red, calculados asi:

    1. CQT con tres bins por semitono. Se queda el maximo de los tres, lo que
       tolera que el instrumento este algo desafinado sin perder la nota.
    2. Saliencia armonica por tecla: se suma la energia de los parciales con
       pesos decrecientes, igual que en el detector en vivo.
    3. Cancelacion iterativa sobre el eje de las teclas. Sin este paso la
       saliencia sola no sirve: un Do4 deja saliencia alta tambien en el Do3
       (cuyo 2o parcial es el Do4), en el Fa2 (cuyo 3o parcial es el Do4) y en
       el Do5 (que es el 2o parcial del Do4). El resultado serian cuatro notas
       fantasma por cada nota real. La cancelacion acepta la nota mas saliente,
       resta su huella y vuelve a mirar, de modo que las explicaciones
       redundantes se quedan sin evidencia.
    4. `frame` sale de comprimir la saliencia con una sigmoide alrededor de un
       umbral adaptativo, calculado sobre la propia grabacion: una toma suave y
       una fuerte no pueden compartir un umbral absoluto.
    5. `onset` sale de la derivada temporal positiva de la saliencia, que es el
       flujo espectral por nota.
    6. `velocity` sale de la saliencia en el ataque, mapeada en decibelios.

    Sus limites son los esperables: en una mezcla densa confunde notas tapadas,
    y con el pedal pisado alarga las notas mas de la cuenta. Un modelo entrenado
    resuelve esas dos cosas bastante mejor, y por eso en produccion se usaria
    `OnsetsAndFramesModel`. Para piano solo, que es el caso que mas importa,
    este camino da un piano roll perfectamente practicable.
    """

    name = "spectral-baseline-1.0"

    def __init__(
        self,
        *,
        hop_size: int = 256,
        harmonic_count: int = 6,
        harmonic_decay: float = 0.6,
        inharmonicity: float = 2e-4,
        max_polyphony: int = 10,
        cancellation_floor: float = 0.18,
        subtraction_factor: float = 0.9,
        partial_decay_exponent: float = 1.0,
        subharmonic_evidence_ratio: float = 0.1,
        neighbour_ratio: float = 0.9,
        audibility_floor: float = 0.0025,
        tonality_ratio: float = 20.0,
        a4: float = 440.0,
    ) -> None:
        self.hop_size = hop_size
        self.harmonic_count = harmonic_count
        self.harmonic_decay = harmonic_decay
        self.inharmonicity = inharmonicity
        #: Maximo de notas que se intentan explicar por fotograma.
        self.max_polyphony = max_polyphony
        #: Saliencia minima, relativa a la nota mas fuerte del fotograma, para
        #: seguir aceptando notas. Es el mismo umbral que el del detector en vivo.
        self.cancellation_floor = cancellation_floor
        #: Fraccion de la contribucion modelada que se resta al aceptar una nota.
        self.subtraction_factor = subtraction_factor
        #: Exponente beta del modelo de decaimiento de parciales, G/k^beta.
        self.partial_decay_exponent = partial_decay_exponent
        #: Evidencia propia minima, relativa a la de la nota que la explicaria,
        #: para aceptar una nota por debajo de otra ya aceptada.
        self.subharmonic_evidence_ratio = subharmonic_evidence_ratio
        #: Energia minima de un semitono, relativa a la del bin contiguo, para
        #: contarlo como nota y no como faldon de ese contiguo.
        self.neighbour_ratio = neighbour_ratio
        #: Energia minima de una tecla, relativa al nivel de ataque de toda la
        #: grabacion, para considerarla audible. Es el unico criterio absoluto.
        self.audibility_floor = audibility_floor
        #: Concentracion minima (pico / mediana) para que un fotograma cuente
        #: como musica y no como ruido.
        self.tonality_ratio = tonality_ratio
        self.a4 = a4
        self._kernels: dict[int, CQTKernel] = {}

    def _kernel(self, sample_rate: int) -> CQTKernel:
        """Nucleo CQT por frecuencia de muestreo, construido una sola vez."""
        if sample_rate not in self._kernels:
            self._kernels[sample_rate] = CQTKernel(
                sample_rate,
                bins_per_octave=36,
                # Se extiende dos semitonos por arriba para que el ultimo Do8
                # tenga bins vecinos y la interpolacion no se quede sin borde.
                highest_midi=PIANO_HIGHEST_MIDI + 2,
                a4=self.a4,
            )
        return self._kernels[sample_rate]

    def predict(
        self,
        audio: np.ndarray,
        sample_rate: int,
        *,
        progress: Callable[[float], None] | None = None,
    ) -> Posteriorgram:
        kernel = self._kernel(sample_rate)
        # La CQT es casi todo el tiempo de una transcripcion, asi que su avance
        # es el avance que vale la pena contar.
        cqt = kernel.transform(audio, self.hop_size, progress=progress)  # (n_frames, n_bins)
        frame_rate = sample_rate / self.hop_size

        per_key = self._collapse_to_semitones(cqt, kernel)
        salience = self._explained_salience(per_key, self._floor_key(kernel))

        # La rama de permanencia va sobre la saliencia pasada por una mediana de
        # tres fotogramas, para tapar agujeros de **uno**: la cancelacion
        # resuelve cada fotograma por su cuenta, y en uno suelto puede aceptar
        # una octava inferior fantasma que explica la nota real como parcial
        # suyo y la cancela. Una nota no deja de sonar 11 ms para volver.
        frame_prob = self._to_frame_probability(
            ndimage.median_filter(salience, size=(3, 1), mode="nearest")
        )
        onset_prob = self._to_onset_probability(salience)
        velocity = self._to_velocity(salience)

        return Posteriorgram(
            onset=onset_prob,
            frame=frame_prob,
            velocity=velocity,
            frame_rate=frame_rate,
            model_name=self.name,
            raw=per_key,
        )

    def _floor_key(self, kernel: CQTKernel) -> int:
        """Primera tecla cuyo fundamental la CQT puede medir de verdad.

        Por debajo de `lowest_resolvable_hz` la ventana se queda corta y el bin
        del fundamental vale cero por construccion, no por silencio. La frontera
        importa porque el guardia contra subarmonicas se apoya precisamente en
        el fundamental, y hay que saber donde deja de existir.
        """
        hz = kernel.lowest_resolvable_hz
        if hz <= 0:
            return 0
        midi = 69.0 + 12.0 * np.log2(hz / self.a4)
        return max(0, min(N_KEYS, int(np.ceil(midi - PIANO_LOWEST_MIDI))))

    def _collapse_to_semitones(self, cqt: np.ndarray, kernel: CQTKernel) -> np.ndarray:
        """De tres bins por semitono a uno por tecla, tomando el maximo.

        El maximo y no la media: si el piano esta 20 cents bajo, la energia cae
        en el bin lateral y promediar la diluiria con dos bins vacios.
        """
        n_frames = cqt.shape[0]
        out = np.zeros((n_frames, N_KEYS))
        per_semitone = kernel.bins_per_octave // 12
        for key in range(N_KEYS):
            midi = PIANO_LOWEST_MIDI + key
            center = int(round(kernel.midi_to_bin(midi)))
            lo = max(0, center - per_semitone // 2)
            hi = min(cqt.shape[1], center + per_semitone // 2 + 1)
            if lo < hi:
                out[:, key] = cqt[:, lo:hi].max(axis=1)
        return out

    def _partial_offsets(self) -> list[tuple[int, float]]:
        """Desplazamiento en teclas de cada parcial, y su peso.

        En escala logaritmica de alturas el parcial k esta 12*log2(k) semitonos
        por encima del fundamental, mas la correccion por inarmonicidad. Se
        redondea a la tecla mas cercana porque la saliencia ya trabaja por tecla.
        """
        out: list[tuple[int, float]] = []
        for k in range(1, self.harmonic_count + 1):
            factor = k * np.sqrt(1 + self.inharmonicity * k * k)
            offset = int(round(12.0 * np.log2(factor)))
            out.append((offset, 1.0 / (k**self.harmonic_decay)))
        return out

    def _explained_salience(self, per_key: np.ndarray, floor_key: int = 0) -> np.ndarray:
        """Saliencia tras cancelar las explicaciones redundantes.

        Por cada fotograma se repite: tomar la tecla mas saliente, anotarla,
        restar de la energia por tecla la huella que le corresponde, y volver a
        medir. Lo que queda es una matriz en la que solo tienen valor las teclas
        que el resto no puede explicar.

        La resta usa el mismo modelo robusto que el detector en vivo: se estima
        la ganancia del decaimiento de parciales con la *mediana* y se resta
        `min(observado, modelado)`. La mediana es lo que permite que una octava
        realmente tocada sobreviva: en Do4 + Do5, los parciales impares del Do4
        son suyos y solo suyos, son mayoria, la mediana se ajusta a ellos y el
        excedente que queda en los pares delata al Do5.
        """
        n_frames, n_keys = per_key.shape
        offsets = self._partial_offsets()
        total_weight = sum(w for _, w in offsets)
        out = np.zeros_like(per_key)

        # Suelo absoluto de audibilidad, referido a toda la grabacion y no al
        # fotograma. Hace falta porque el resto del criterio es relativo: se toma
        # el pico del fotograma y se aceptan las candidatas que no esten
        # demasiado por debajo de el. En un fotograma con musica eso funciona,
        # pero en uno practicamente mudo -- el silencio inicial, el hueco entre
        # dos frases, la cola ya extinguida -- el "pico" es ruido de fondo, y
        # medido contra si mismo el ruido sale sobresaliente: de ahi salian notas
        # graves inventadas con confianza 0,95 y velocidad 1, es decir, 48 dB por
        # debajo de todo lo demas de la pieza.
        #
        # El percentil 99,9 de la energia por tecla estima el nivel de los
        # ataques reales; un cuatrocientosavo de eso son unos 52 dB por debajo,
        # mas de lo que separa un pianissimo de un fortissimo en un piano, asi
        # que ninguna nota tocada cae por debajo y el ruido no llega.
        reference = float(np.percentile(per_key, 99.9)) if per_key.size else 0.0
        audible_floor = reference * self.audibility_floor

        # Un fotograma rodeado de musica no es ruido, por repartida que tenga la
        # energia: es el ataque de un martillo, que durante unos 20 ms es ruido
        # de banda ancha antes de que la cuerda vibre limpia. Descartarlo abria
        # un hueco en mitad de la subida y partia la curva de ataque en dos
        # jorobas, asi que un acorde se detectaba dos veces. Lo que el criterio
        # sigue filtrando es lo que debe: ruido **sostenido**, que dura mucho
        # mas que estos pocos fotogramas.
        tonal = np.array([self._is_tonal(per_key[t]) for t in range(n_frames)])
        bridged = np.zeros(n_frames, dtype=bool)
        for t in range(n_frames):
            if tonal[t]:
                continue
            lo = max(0, t - TRANSIENT_BRIDGE_FRAMES)
            hi = min(n_frames, t + TRANSIENT_BRIDGE_FRAMES + 1)
            if tonal[lo:t].any() and tonal[t + 1 : hi].any():
                bridged[t] = True

        for t in range(n_frames):
            residual = per_key[t].copy()
            observed = per_key[t]
            if residual.max() <= audible_floor:
                continue
            if not tonal[t] and not bridged[t]:
                continue
            # `resolved` dice "ya considerada, no volver a mirarla"; `accepted`
            # dice "esta sonando". Hay que separarlas: una tecla descartada por
            # fuga o por eco queda resuelta pero NO suena, y si se la toma por
            # aceptada pasa a avalar como explicacion a otras teclas que tampoco
            # estan, encadenando fantasmas.
            resolved = np.zeros(n_keys, dtype=bool)
            accepted = np.zeros(n_keys, dtype=bool)
            first_peak = 0.0

            for _ in range(self.max_polyphony):
                salience = self._salience_vector(residual, offsets, total_weight)
                salience[resolved] = 0.0
                key = int(np.argmax(salience))
                value = float(salience[key])
                if value <= 0:
                    break
                if float(observed[key]) <= audible_floor:
                    # Por debajo del suelo absoluto: no suena, por muy
                    # sobresaliente que parezca dentro de este fotograma.
                    resolved[key] = True
                    continue
                if first_peak == 0.0:
                    first_peak = value
                elif value < first_peak * self.cancellation_floor:
                    break

                if self._is_spectral_skirt(observed, key, n_keys):
                    # Faldon espectral del semitono vecino, no una nota.
                    resolved[key] = True
                    continue

                if not self._has_independent_evidence(
                    observed, key, accepted, n_keys, floor_key
                ):
                    # Es una subarmonica fantasma: toda su evidencia la explica
                    # una nota ya aceptada. Se marca como resuelta para no volver
                    # a considerarla y se sigue buscando.
                    resolved[key] = True
                    continue

                out[t, key] = value
                resolved[key] = True
                accepted[key] = True
                self._subtract_partials(residual, observed, key, offsets)

        return out

    def _is_tonal(self, observed: np.ndarray) -> bool:
        """Decide si un fotograma contiene notas o solo ruido.

        El suelo de audibilidad se mide contra el nivel de la propia grabacion, y
        eso deja un hueco: en una grabacion que es *toda* ruido, el ruido es su
        propia referencia y lo supera. Hacian falta 30 notas inventadas a partir
        de ruido blanco para verlo.

        Lo que distingue una nota del ruido no es el nivel, es la concentracion.
        Una nota concentra su energia en unas pocas teclas -- su fundamental y
        sus parciales -- y deja el resto practicamente vacio; el ruido la reparte
        por igual entre las 88. Medido como pico dividido por mediana, el ruido
        blanco se queda entre 4 y 7, y cualquier musica pasa de 110, incluso una
        nota con ruido encima. Entre un extremo y otro hay mas de un orden de
        magnitud, asi que el umbral se puede poner holgado por los dos lados.

        Es la entropia espectral de toda la vida, calculada con el estadistico
        mas barato que sirve.
        """
        active = observed[observed > 0]
        if active.size == 0:
            return False
        median = float(np.median(active))
        if median <= 0:
            return True
        return float(observed.max()) / median >= self.tonality_ratio

    def _is_spectral_skirt(self, observed: np.ndarray, key: int, n_keys: int) -> bool:
        """Descarta un semitono que es solo el faldon de la nota de al lado.

        Una linea espectral no cae a plomo fuera de su bin. Mientras la nota
        suena quieta el faldon es despreciable, pero en los bordes -- el ataque,
        y sobre todo el apagado -- la nota cambia de amplitud dentro de la
        ventana de analisis, y modular una sinusoide es ensancharla. Al soltar la
        tecla, los dos semitonos vecinos llegan a alcanzar el 60 % del pico
        durante unos 100 ms.

        Medido en fuerza relativa no se puede separar de una segunda menor de
        verdad, asi que no se mide la fuerza sino la **forma**. Un faldon es
        monotono: baja segun se aleja del pico, porque es un unico maximo
        ensanchado. Dos notas tocadas a la vez dan dos maximos, cada uno
        sostenido por sus propios parciales. Asi que se exige que la candidata no
        este dominada por un bin contiguo: puede ser igual de fuerte, puede ser
        algo mas debil, pero si su vecino la supera con holgura entonces no es
        una nota, es la falda de ese vecino.

        El margen del 10 % es lo que deja pasar un cluster cromatico real, donde
        las dos notas rara vez suenan exactamente igual de fuerte, sin dejar
        pasar un faldon, que esta muy por debajo.

        El detector en vivo usa para esto mismo 0,12 en vez de 0,9, y la
        diferencia es deliberada, no un descuido. Aqui se analiza la grabacion
        entera, apagados incluidos, que es donde el faldon se dispara; alli se
        analiza la ventana del ataque y nada mas, y ahi el faldon medido no
        pasa del 1,4 %. Barrido sobre pares de semitonos contiguos en este
        modelo:

            ratio   pares mal   notas solas mal   (de 21)
             0,90       6             0
             0,50       8             2
             0,30       8             2
             0,12       7             2

        Es decir, traer aqui el valor del detector en vivo empeoraria las dos
        cosas. Cada uno esta en su optimo medido.
        """
        own = float(observed[key])
        for neighbour in (key - 1, key + 1):
            if not 0 <= neighbour < n_keys:
                continue
            if own < self.neighbour_ratio * float(observed[neighbour]):
                return True
        return False

    def _has_independent_evidence(
        self,
        observed: np.ndarray,
        key: int,
        accepted: np.ndarray,
        n_keys: int,
        floor_key: int,
    ) -> bool:
        """Comprueba que una nota no sea el eco subarmonico de otra ya aceptada.

        El caso: suena un Do4 y la saliencia del Do3 tambien se dispara, porque
        el 2o parcial del Do3 es exactamente el Do4, el 4o es el Do5, y asi todos
        los pares. Visto desde la serie armonica, el Do3 "explica" cuanto suena
        sin aportar nada.

        Lo que lo decide es un hecho fisico sin excepciones: **los parciales solo
        suben**. El fundamental de una nota no puede ser el parcial de ninguna
        nota mas aguda, asi que la energia en su propio bin es, por construccion,
        evidencia que ninguna nota ya aceptada puede haber puesto ahi. Si el bin
        del fundamental esta vacio, la nota no esta sonando.

        No vale mirar en su lugar los parciales impares, el 3o (+19 semitonos) y
        el 5o (+28), que es lo que hacia la version anterior: en un acorde de Do
        mayor el 3er parcial del Do3 fantasma cae justo sobre el Sol4 *realmente
        tocado*, y el fantasma pasaba el filtro con evidencia prestada. Por eso
        el fundamental se exige, no se sugiere.

        Solo hay un sitio donde esto no se puede aplicar: por debajo de
        `floor_key` la ventana de la CQT no alcanza y el bin del fundamental vale
        cero aunque la nota suene. Ahi, y solo ahi, se recurre a los parciales
        impares, pero exigiendo los **dos** a la vez. Con uno bastaba para que
        una coincidencia bastara; con los dos hace falta que el acorde conspire
        en dos sitios independientes a la vez, que es mucho menos probable.
        """
        suspects = [key + 12, key + 19, key + 24]
        explainer = next(
            (q for q in suspects if q < n_keys and accepted[q] and observed[q] > 0),
            None,
        )
        if explainer is None:
            # Nadie mas aguda ya aceptada puede explicarla: no es un eco.
            return True

        needed = self.subharmonic_evidence_ratio * float(observed[explainer])

        if key >= floor_key:
            return float(observed[key]) >= needed

        traces = [observed[key + d] for d in (19, 28) if key + d < n_keys]
        return bool(traces) and all(float(x) >= needed for x in traces)

    def _salience_vector(
        self,
        energy: np.ndarray,
        offsets: list[tuple[int, float]],
        total_weight: float,
    ) -> np.ndarray:
        """Saliencia armonica de un unico fotograma."""
        n_keys = energy.size
        salience = np.zeros(n_keys)
        for offset, weight in offsets:
            if offset >= n_keys:
                continue
            take = n_keys - offset
            salience[:take] += weight * energy[offset : offset + take]
        return salience / total_weight

    def _subtract_partials(
        self,
        residual: np.ndarray,
        observed: np.ndarray,
        key: int,
        offsets: list[tuple[int, float]],
    ) -> None:
        """Resta la contribucion estimada de una nota aceptada."""
        n_keys = residual.size
        beta = self.partial_decay_exponent

        gains: list[float] = []
        for k, (offset, _) in enumerate(offsets, start=1):
            idx = key + offset
            if idx >= n_keys:
                break
            amp = float(observed[idx])
            if amp > 0:
                gains.append(amp * (k**beta))
        if not gains:
            return
        gain = float(np.median(gains))

        for k, (offset, _) in enumerate(offsets, start=1):
            idx = key + offset
            if idx >= n_keys:
                break
            modelled = (gain / (k**beta)) * self.subtraction_factor
            residual[idx] = max(0.0, float(residual[idx]) - modelled)

    def _to_frame_probability(self, salience: np.ndarray) -> np.ndarray:
        """Comprime la saliencia a [0,1] con un umbral adaptativo.

        El umbral se fija en un percentil alto de toda la grabacion: la mayor
        parte de la matriz tiempo-altura esta vacia (en cada instante suenan unas
        pocas de 88 teclas), asi que un percentil alto estima bien el nivel que
        separa "hay nota" de "no hay nota", sea cual sea la dinamica de la toma.
        """
        active = salience[salience > 0]
        if active.size == 0:
            return np.zeros_like(salience)
        # Tras la cancelacion, la matriz es muy dispersa: solo las teclas
        # aceptadas tienen valor. El percentil se calcula sobre esos valores, no
        # sobre toda la matriz, asi que se usa uno mas bajo que antes.
        threshold = float(np.percentile(active, 55.0))
        if threshold <= 0:
            return np.zeros_like(salience)

        # Sigmoide en **decibelios**, no en la saliencia lineal.
        #
        # La dinamica de un piano es multiplicativa: entre un pianissimo y un
        # fortissimo hay unos 48 dB, un factor de 250. Una sigmoide lineal
        # centrada en un percentil no puede cubrir eso -- cualquier nota 15 dB
        # por debajo del centro cae a una probabilidad de 0,09, muy por debajo
        # del umbral -- y el efecto era el peor posible para una app de
        # estudio: con melodia forte y acompanamiento piano, la textura mas
        # corriente que hay, desaparecia el acompanamiento entero, es decir la
        # mano izquierda. Medido sobre una bateria de 16 casos (82 notas), este
        # cambio y el de la rama de ataques recuperan cinco notas, todas ellas
        # las mas flojas de su toma.
        #
        # 20 dB de anchura es ademas lo que separa un mezzoforte de un
        # pianissimo, asi que la sigmoide cubre la dinamica de la pieza.
        with np.errstate(divide="ignore"):
            db = 20.0 * np.log10(np.maximum(salience, 1e-12) / threshold)
        prob = 1.0 / (1.0 + np.exp(-db / FRAME_WIDTH_DB))
        return np.where(salience > 0, prob, 0.0)

    def _to_onset_probability(self, salience: np.ndarray) -> np.ndarray:
        """Derivada temporal positiva de la saliencia, suavizada.

        El suavizado previo en el tiempo quita el temblor fotograma a fotograma
        que produciria ataques duplicados; el ancho (tres fotogramas, unos 35 ms
        a 86 fps) es mas corto que el ataque de un martillo, asi que no borra
        ataques legitimos.
        """
        smoothed = ndimage.uniform_filter1d(salience, size=3, axis=0, mode="nearest")
        diff = np.diff(smoothed, axis=0, prepend=smoothed[:1])
        rising = np.maximum(diff, 0.0)

        # Dos medidas de la subida, y vale cualquiera de las dos.
        #
        # Medida en absoluto, el ataque de una nota fuerte vale cien veces mas
        # que el de una suave, y como el umbral se fija en un percentil comun a
        # toda la matriz, el repique de un bajo flojo mientras suena una
        # melodia fuerte no lo alcanza nunca. Dividiendo por el nivel previo,
        # la magnitud pasa a ser "en que proporcion ha crecido", que es la
        # misma para un golpe fuerte y uno flojo, porque volver a pulsar una
        # tecla multiplica su energia en vez de sumarle una cantidad fija.
        #
        # El sumando del denominador es un nivel de referencia bajo de la
        # propia grabacion: evita que una tecla practicamente muda, donde
        # cualquier residuo cambia por un factor enorme, produzca subidas
        # relativas gigantes de la nada.
        active_level = salience[salience > 0]
        floor = float(np.percentile(active_level, 50.0)) if active_level.size else 1.0
        previous = np.vstack([smoothed[:1], smoothed[:-1]])
        relative = rising / (previous + max(floor, 1e-12))

        # Hacen falta las dos, y basta con una. La absoluta reconoce la primera
        # nota de una frase, que nace del silencio: ahi no hay proporcion que
        # medir. La relativa reconoce el repique de un bajo flojo mientras
        # suena una melodia fuerte, que en absoluto no alcanza nunca el umbral
        # porque el ataque de la melodia vale cien veces mas.
        #
        # Quedarse solo con la relativa costaba justamente eso: la primera nota
        # de un pasaje rapido desaparecia, porque las demas, repicando sobre
        # cuerdas que aun sonaban, subian el percentil por encima de ella.
        #
        # Cada una se normaliza por su propio percentil antes de compararlas,
        # porque no estan en las mismas unidades, y se toma la mayor.
        return np.maximum(_sigmoid_over_percentile(rising), _sigmoid_over_percentile(relative))

    def _to_velocity(self, salience: np.ndarray) -> np.ndarray:
        """Mapea la saliencia a [0,1] en escala de decibelios."""
        peak = float(salience.max()) if salience.size else 0.0
        if peak <= 0:
            return np.zeros_like(salience)
        with np.errstate(divide="ignore"):
            db = 20.0 * np.log10(np.maximum(salience, 1e-12) / peak)
        # 48 dB de rango util, de pianissimo a fortissimo.
        return np.clip((db + 48.0) / 48.0, 0.0, 1.0)


class OnsetsAndFramesModel:
    """Carga de un modelo entrenado tipo Onsets and Frames.

    Arquitectura de referencia
    --------------------------
    Entrada: espectrograma mel en escala logaritmica, 229 bandas, muestreado a
    16 kHz con salto de 512 muestras (unos 32 ms por fotograma).

    Dos ramas que comparten el mismo tronco convolucional (tres capas, 48, 48 y
    96 filtros de 3x3, con submuestreo en frecuencia):

        rama de ataques:     tronco -> BiLSTM(128 por sentido) -> 88 sigmoides
        rama de permanencia: tronco -> 88 sigmoides, condicionada por la salida
                             de la rama de ataques -> BiLSTM(128) -> 88 sigmoides

    La condicion es la aportacion central del trabajo: la rama de permanencia no
    decide sola cuando nace una nota, sino que necesita el permiso de la de
    ataques. Una tercera cabeza estima la velocity a partir del audio normalizado.

    Contrato
    --------
    Se espera un archivo de pesos cuya inferencia devuelva exactamente
    `Posteriorgram`. Cualquier red que cumpla eso (la original, hFT-Transformer,
    Basic Pitch) es intercambiable aqui sin tocar el pipeline.

    En este repositorio no se incluyen pesos. La clase existe para dejar escrito
    el contrato y para que la ruta de produccion sea explicita; si se instancia
    sin un archivo valido, falla diciendo exactamente eso en vez de degradarse en
    silencio a otra cosa.
    """

    name = "onsets-and-frames"

    #: Parametros del frontend de referencia.
    SAMPLE_RATE = 16000
    HOP_SIZE = 512
    MEL_BINS = 229
    #: Umbrales de decodificacion habituales en la implementacion de referencia.
    ONSET_THRESHOLD = 0.5
    FRAME_THRESHOLD = 0.5

    def __init__(self, checkpoint: str | Path) -> None:
        self.checkpoint = Path(checkpoint)
        if not self.checkpoint.exists():
            raise FileNotFoundError(
                f"No hay pesos en {self.checkpoint}. Este repositorio no incluye un "
                "modelo entrenado: usa SpectralBaselineModel, que no los necesita, "
                "o apunta a un checkpoint propio."
            )
        raise NotImplementedError(
            "La inferencia necesita un runtime de red neuronal (PyTorch, ONNX "
            "Runtime o TensorFlow), que no es dependencia de este servicio. "
            "Implementa predict() devolviendo un Posteriorgram y el resto del "
            "pipeline funciona sin cambios."
        )

    def predict(self, audio: np.ndarray, sample_rate: int) -> Posteriorgram:  # pragma: no cover
        raise NotImplementedError
