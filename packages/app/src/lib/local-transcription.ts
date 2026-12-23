/**
 * Transcripcion en el propio dispositivo.
 *
 * El servicio de Python es mejor -- puede cargar un modelo entrenado y no tiene
 * prisa -- pero vive en `127.0.0.1`, y en un iPad no hay ningun 127.0.0.1 que
 * valga: la app instalada en la pantalla de inicio no tiene detras ningun
 * servidor. Sin esto, importar una cancion, que es lo primero que hace quien
 * abre la app, solo funcionaria en el portatil del que la escribio.
 *
 * Asi que se intenta el servicio y, si no contesta, se transcribe aqui con el
 * mismo algoritmo portado a TypeScript.
 */

import type { TranscriptionResult } from "@anything-piano/core";
import { transcribeAudio } from "@anything-piano/dsp";

/** Decodifica un archivo de audio a muestras mono. */
async function decodeToMono(file: Blob): Promise<{ samples: Float32Array; sampleRate: number }> {
  const bytes = await file.arrayBuffer();
  // `OfflineAudioContext` decodifica sin tocar la tarjeta de sonido ni pedir
  // permisos, y acepta todo lo que el navegador sepa leer: en iOS eso incluye
  // m4a y mp3, que es lo que sale de la biblioteca de musica de un iPad.
  const context = new OfflineAudioContext(1, 1, 44100);
  const buffer = await context.decodeAudioData(bytes);

  if (buffer.numberOfChannels === 1) {
    return { samples: buffer.getChannelData(0), sampleRate: buffer.sampleRate };
  }
  // Se mezcla a mono sumando y dividiendo, no quedandose con un canal: en una
  // grabacion estereo de piano los dos canales llevan informacion distinta y
  // tirar uno es tirar la mitad de las notas graves en algunas tomas.
  const length = buffer.length;
  const mono = new Float32Array(length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < length; i++) mono[i] = mono[i]! + data[i]!;
  }
  for (let i = 0; i < length; i++) mono[i] = mono[i]! / buffer.numberOfChannels;
  return { samples: mono, sampleRate: buffer.sampleRate };
}

/**
 * Si vale la pena siquiera intentar llamar al servicio.
 *
 * Desde una pagina servida por https, una peticion a `http://127.0.0.1` es
 * contenido mixto y el navegador la bloquea siempre, sin excepcion y sin que
 * haya nada que configurar. Es justo el caso de la app publicada en Pages y
 * abierta en un iPad. Intentarlo igualmente solo sirve para retrasar la
 * importacion y dejar un error rojo en la consola, asi que se comprueba antes.
 */
export function serviceIsReachable(serviceUrl: string): boolean {
  if (typeof window === "undefined") return true;
  if (window.location.protocol !== "https:") return true;
  return !serviceUrl.startsWith("http://");
}

/** Si el navegador puede transcribir sin servidor. */
export function canTranscribeLocally(): boolean {
  return typeof OfflineAudioContext !== "undefined";
}

export async function transcribeFileLocally(
  file: Blob,
  onProgress?: (stage: string) => void,
): Promise<TranscriptionResult> {
  onProgress?.("Leyendo el audio");
  const { samples, sampleRate } = await decodeToMono(file);

  onProgress?.("Analizando: 0 %");
  const result = await transcribeAudio(samples, sampleRate, {
    onProgress: async (fraction) => {
      onProgress?.(`Analizando: ${Math.round(fraction * 100)} %`);
      // Ceder el hilo. Sin esto la pestaña se queda congelada durante todo el
      // analisis y iOS llega a ofrecer cerrarla por no responder.
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  });

  return {
    notes: result.notes,
    tempoBpm: result.tempoBpm,
    timeSignature: result.timeSignature,
    downbeatOffsetSec: result.downbeatOffsetSec,
    keyRoot: result.keyRoot,
    keyIsMinor: result.keyIsMinor,
    // El pedal no se estima aqui: haria falta seguir el decaimiento de cada
    // cuerda por separado. Decir que no hay pedal es mejor que inventarlo.
    sustainPedal: [],
    model: "espectral-navegador",
  };
}
