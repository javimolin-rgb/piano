"""Transformada de Q constante (CQT).

Por que no basta una FFT
------------------------
La FFT reparte sus bins linealmente: a 44100 Hz con N = 4096, cada bin cubre
10.8 Hz, igual en todo el espectro. Pero la musica es logaritmica. En la octava
mas grave del piano un semitono son 1.6 Hz (menos de un bin: dos notas vecinas
caen en el mismo sitio), y en la mas aguda son 240 Hz (24 bins: se desperdicia
resolucion donde no hace falta).

La CQT usa un bin por fraccion de semitono y ajusta la ventana a cada
frecuencia, manteniendo constante la razon

    Q = f_k / delta_f_k

Con B bins por octava, dos bins vecinos distan un factor 2^(1/B), de donde

    Q = 1 / (2^(1/B) - 1)

Para B = 36 (tres bins por semitono, suficiente para medir desafinacion) sale
Q = 51.4, y la ventana de cada bin mide

    N_k = Q * sr / f_k

El coste
--------
Para el La0 (27.5 Hz) eso son 51.4 * 44100 / 27.5 = 82.000 muestras, casi dos
segundos. No es un defecto de la implementacion: es el principio de
incertidumbre. Distinguir dos frecuencias separadas 1.6 Hz exige observar al
menos 1/1.6 = 0.6 s de senal, hagase como se haga. Por eso en el extremo grave
se recurre a los armonicos, que estan mas arriba y si se resuelven rapido, igual
que hace el oido.

Implementacion
--------------
Se usa el metodo de los nucleos dispersos (Brown y Puckette, 1992): se precalcula
una matriz en la que cada fila es el nucleo complejo de un bin (su sinusoide
enventanada), se descartan los coeficientes casi nulos y se multiplica por el
espectro de la senal. Una vez construida, cada fotograma es un producto
matricial, y como la matriz es dispersa (cada bin solo toca los bins de la FFT
cercanos a su frecuencia) el coste es una fraccion del producto denso.

El tope de ventana
------------------
El bin mas grave pide una ventana de unas 41.000 muestras a 22050 Hz, casi dos
segundos, lo que obligaria a una FFT de 65536 puntos por fotograma. La ventana se
limita por eso a `max_window`, 16384 por defecto.

La consecuencia es concreta y conviene decirla: con el tope por defecto, los bins
por debajo de unos 69 Hz (Do#2, MIDI 37) quedan a cero. Esas notas no se pierden,
se detectan por sus armonicos, que caen mas arriba y si se resuelven; es como las
oye el oido, porque en un piano real el fundamental de las notas mas graves apenas
lo radia la caja. Lo que se pierde es la evidencia *directa* del fundamental en
las 16 teclas mas graves.

Conviene dejar constancia de un camino que no era: durante la puesta a punto
aparecieron notas graves inventadas, y la primera sospecha fue este tope, porque
sin fundamental medible el filtro contra subarmonicas se queda sin su mejor
criterio. Se subio el tope a 65536 y se midio: cuesta 0,46 s por cada 5 s de
audio en vez de 0,11 s, baja el piso a 17 Hz y mete las 88 teclas dentro... y no
arreglaba nada. Los fantasmas seguian, porque su causa era otra (un umbral
relativo al fotograma que convertia el ruido del silencio en nota; vease
`audibility_floor` en `model.py`). Corregida esa, 16384 acierta en todas las
pruebas y 65536 acierta en una menos, ademas de tardar cuatro veces mas: la
ventana larga empeora la resolucion temporal y parte alguna nota en dos.

La leccion, anotada aqui para quien vuelva a sospechar del tope: el tope cuesta
evidencia directa del fundamental en el registro mas grave, y eso es real, pero
no era la causa de los fantasmas. El parametro sigue expuesto porque a frecuencias
de muestreo mas altas la ventana que pide el bin grave crece.
"""

from __future__ import annotations

from collections.abc import Callable

import numpy as np
from scipy import sparse

from .schema import PIANO_HIGHEST_MIDI, PIANO_LOWEST_MIDI


def midi_to_freq(midi: float | np.ndarray, a4: float = 440.0):
    """Frecuencia de una nota MIDI. f(m) = A4 * 2^((m-69)/12)."""
    return a4 * np.power(2.0, (np.asarray(midi, dtype=float) - 69.0) / 12.0)


#: Fotogramas por lote en `CQTKernel.transform`.
#:
#: Cada lote ocupa `lote x n_fft` numeros complejos: con 512 y una ventana de
#: 16384 son unos 67 MB, que caben en cualquier sitio. Subirlo no acelera -- el
#: cuello es el producto con el nucleo, que ya esta vectorizado -- y bajarlo
#: mucho si penaliza, porque cada lote paga el coste fijo de las llamadas.
FRAMES_POR_LOTE = 512


class CQTKernel:
    """Nucleos precalculados de una CQT.

    Se construye una vez por frecuencia de muestreo y se reutiliza para todos
    los fotogramas y todas las canciones.
    """

    def __init__(
        self,
        sample_rate: int,
        bins_per_octave: int = 36,
        lowest_midi: int = PIANO_LOWEST_MIDI,
        highest_midi: int = PIANO_HIGHEST_MIDI,
        *,
        sparsity_threshold: float = 0.0054,
        max_window: int = 2 ** 14,
        a4: float = 440.0,
    ) -> None:
        self.sample_rate = sample_rate
        self.bins_per_octave = bins_per_octave
        self.lowest_midi = lowest_midi
        self.a4 = a4

        semitones = highest_midi - lowest_midi
        self.n_bins = int(semitones * bins_per_octave / 12) + 1
        # Q = 1 / (2^(1/B) - 1): la razon entre frecuencia y ancho de banda que
        # se mantiene constante en todos los bins.
        self.q = 1.0 / (2.0 ** (1.0 / bins_per_octave) - 1.0)

        self.frequencies = midi_to_freq(
            lowest_midi + np.arange(self.n_bins) * 12.0 / bins_per_octave, a4
        )

        # La ventana mas larga la pide el bin mas grave, con el tope aplicado.
        longest = int(np.ceil(self.q * sample_rate / self.frequencies[0]))
        self.fft_size = int(2 ** np.ceil(np.log2(min(longest, max_window))))

        #: Frecuencia mas baja que la ventana permite resolver. Por debajo, los
        #: bins quedan a cero y la altura se recupera por armonicos.
        self.lowest_resolvable_hz = self.q * sample_rate / self.fft_size

        self._kernel = self._build_kernel(sparsity_threshold)

    def _build_kernel(self, sparsity_threshold: float) -> sparse.csr_matrix:
        """Matriz dispersa (n_bins, fft_size/2+1) con el nucleo de cada bin."""
        n_fft = self.fft_size
        kernel = np.zeros((self.n_bins, n_fft // 2 + 1), dtype=np.complex128)

        for k, freq in enumerate(self.frequencies):
            length = int(np.ceil(self.q * self.sample_rate / freq))
            if length > n_fft:
                # Bin demasiado grave para la FFT elegida: se deja a cero y la
                # altura se recupera por sus armonicos, que si caben.
                continue

            # Sinusoide compleja enventanada, centrada en la FFT para que la
            # fase sea coherente entre bins.
            window = np.hanning(length)
            t = np.arange(length)
            atom = window * np.exp(2j * np.pi * freq * t / self.sample_rate) / length

            padded = np.zeros(n_fft, dtype=np.complex128)
            start = (n_fft - length) // 2
            padded[start : start + length] = atom

            # El atomo es complejo, asi que hace falta la FFT completa. Se queda
            # solo la mitad de frecuencias positivas: el atomo es analitico (una
            # exponencial compleja de frecuencia positiva), asi que su energia en
            # la mitad negativa es despreciable y descartarla no cambia el
            # resultado, pero permite multiplicar por la rfft de la senal, que es
            # la mitad de cara.
            spec = np.fft.fft(padded)[: n_fft // 2 + 1]
            # Se anulan los coeficientes despreciables: deja la matriz dispersa
            # y acelera el producto sin cambiar el resultado de forma audible.
            # Se anulan los coeficientes despreciables respecto al maximo de este
            # mismo bin. El criterio es relativo y no absoluto porque la amplitud
            # de los atomos varia varios ordenes de magnitud entre el bin mas
            # grave y el mas agudo; con un umbral absoluto, los agudos se
            # quedarian sin nucleo.
            peak = np.max(np.abs(spec))
            if peak > 0:
                spec[np.abs(spec) < sparsity_threshold * peak] = 0
            kernel[k] = np.conj(spec)

        return sparse.csr_matrix(kernel)

    @property
    def sparsity(self) -> float:
        """Fraccion de coeficientes no nulos del nucleo."""
        total = self._kernel.shape[0] * self._kernel.shape[1]
        return float(self._kernel.nnz) / total if total else 0.0

    def transform_frame(self, frame: np.ndarray) -> np.ndarray:
        """Magnitud de la CQT de un fotograma de `fft_size` muestras."""
        if len(frame) < self.fft_size:
            frame = np.pad(frame, (0, self.fft_size - len(frame)))
        spec = np.fft.rfft(frame[: self.fft_size])
        return np.abs(self._kernel @ spec)

    def transform(
        self,
        signal_in: np.ndarray,
        hop_size: int,
        *,
        progress: Callable[[float], None] | None = None,
    ) -> np.ndarray:
        """CQT de una senal completa.

        Los fotogramas van centrados: el fotograma i se centra en la muestra
        i*hop, con la senal rellenada por reflexion en los extremos. Asi el
        analisis cubre la pieza entera, incluida la primera nota, en lugar de
        empezar media ventana mas tarde.

        El calculo va vectorizado -- una rfft por lotes y un producto disperso,
        no fotograma a fotograma -- pero **por lotes de fotogramas**, no sobre
        la cancion entera. Hacerlo de una vez cuesta `n_fotogramas x n_fft`
        numeros complejos: medido, 2,1 GB de pico con **un solo minuto** de
        audio, y 3,4 GB solo de espectros con cinco. Eso no es lento, es que no
        cabe: el proceso muere. Por lotes, el pico no depende de la duracion.

        :param progress: se llama con la fraccion hecha, de 0 a 1. Una
            transcripcion larga sin esto es una pantalla quieta durante
            minutos, que no se distingue de algo colgado.
        :returns: matriz (n_frames, n_bins) de magnitudes.
        """
        signal_in = np.asarray(signal_in, dtype=np.float64)
        if signal_in.size == 0:
            return np.zeros((0, self.n_bins))

        half = self.fft_size // 2
        pad_mode = "reflect" if signal_in.size > half else "constant"
        padded = np.pad(signal_in, (half, half), mode=pad_mode)

        n_frames = 1 + (len(signal_in) - 1) // hop_size
        # Vista por zancadas: los fotogramas solapados comparten memoria en vez
        # de copiarse. Hay que recortarla con un *corte* -- inicio:fin:paso --
        # y no con una lista de posiciones: indexar con una lista es indexado
        # avanzado, que copia, y la copia es la matriz entera de fotogramas.
        # Medido con tres minutos de audio: 2,0 GB de copia que no hacia falta.
        ventanas = np.lib.stride_tricks.sliding_window_view(padded, self.fft_size)

        salida = np.empty((n_frames, self.n_bins))
        for inicio in range(0, n_frames, FRAMES_POR_LOTE):
            fin = min(inicio + FRAMES_POR_LOTE, n_frames)
            lote = ventanas[inicio * hop_size : (fin - 1) * hop_size + 1 : hop_size]
            spectra = np.fft.rfft(lote, axis=1)
            # (n_bins, n_fft) @ (n_fft, n_lote) -> (n_bins, n_lote), traspuesto.
            salida[inicio:fin] = np.abs((self._kernel @ spectra.T).T)
            if progress is not None:
                progress(fin / n_frames)
        return salida

    def bin_to_midi(self, bin_index: float) -> float:
        """Nota MIDI (fraccionaria) de un indice de bin."""
        return self.lowest_midi + bin_index * 12.0 / self.bins_per_octave

    def midi_to_bin(self, midi: float) -> float:
        """Indice de bin (fraccionario) de una nota MIDI."""
        return (midi - self.lowest_midi) * self.bins_per_octave / 12.0
