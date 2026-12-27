/**
 * Cliente del servicio de transcripcion.
 *
 * Habla con `services/transcription` y devuelve un `TranscriptionResult` que
 * `buildSong` consume tal cual. El servicio emite los campos ya en camelCase a
 * proposito, asi que aqui no hay capa de traduccion: lo unico que se hace es
 * comprobar que lo recibido tiene la forma esperada, porque un JSON ajeno es
 * justo el sitio por donde entra un `undefined` que revienta tres capas mas
 * abajo, donde ya no se sabe de donde vino.
 */

import { SourceKind, type TranscriptionResult } from "@anything-piano/core";

/** Base del servicio. En desarrollo, el puerto que levanta `server.py`. */
// Se reexporta desde los ajustes, que es donde vive: quien ya lo importaba de
// aqui no tiene por que enterarse de la mudanza.
import { DEFAULT_SERVICE_URL } from "./ajustes-servicio";

// Se reexporta porque vive en los ajustes: quien ya lo importaba de aqui no
// tiene por que enterarse de la mudanza.
export { DEFAULT_SERVICE_URL };

export type Progress = (stage: string) => void;

export class TranscriptionError extends Error {}

function expectNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TranscriptionError(`el servicio devolvio '${field}' invalido`);
  }
  return value;
}

/** Valida la respuesta del servicio y la convierte al tipo del cliente. */
export function parseTranscription(payload: unknown): TranscriptionResult {
  if (typeof payload !== "object" || payload === null) {
    throw new TranscriptionError("el servicio no devolvio un objeto");
  }
  const raw = payload as Record<string, unknown>;
  if (!Array.isArray(raw.notes)) {
    throw new TranscriptionError("el servicio no devolvio notas");
  }

  const notes = raw.notes.map((item, index) => {
    if (typeof item !== "object" || item === null) {
      throw new TranscriptionError(`la nota ${index} no es un objeto`);
    }
    const note = item as Record<string, unknown>;
    return {
      midi: expectNumber(note.midi, `notes[${index}].midi`),
      onsetSec: expectNumber(note.onsetSec, `notes[${index}].onsetSec`),
      offsetSec: expectNumber(note.offsetSec, `notes[${index}].offsetSec`),
      velocity: expectNumber(note.velocity, `notes[${index}].velocity`),
      confidence: expectNumber(note.confidence, `notes[${index}].confidence`),
    };
  });

  const signature = Array.isArray(raw.timeSignature) ? raw.timeSignature : [4, 4];

  return {
    notes,
    tempoBpm: expectNumber(raw.tempoBpm, "tempoBpm"),
    timeSignature: [Number(signature[0]) || 4, Number(signature[1]) || 4],
    downbeatOffsetSec: typeof raw.downbeatOffsetSec === "number" ? raw.downbeatOffsetSec : 0,
    keyRoot: typeof raw.keyRoot === "number" ? raw.keyRoot : 0,
    keyIsMinor: Boolean(raw.keyIsMinor),
    sustainPedal: Array.isArray(raw.sustainPedal)
      ? (raw.sustainPedal as unknown[]).map((span) => {
          const pair = Array.isArray(span) ? span : [0, 0];
          return [Number(pair[0]) || 0, Number(pair[1]) || 0] as [number, number];
        })
      : [],
    model: typeof raw.model === "string" ? raw.model : "desconocido",
    // Solo viene cuando se busco por nombre: dice que video acabo usando
    // `yt-dlp`, que no lo eligio el usuario.
    resolvedTitle: typeof raw.resolvedTitle === "string" ? raw.resolvedTitle : undefined,
  };
}

/** Clasifica un enlace igual que hace el servicio, para enseñarlo en la interfaz. */
export function classifyLink(url: string): SourceKind | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (/(^|\.)youtube\.com$|(^|\.)youtu\.be$/.test(host)) return SourceKind.YouTube;
  if (/(^|\.)tiktok\.com$/.test(host)) return SourceKind.TikTok;
  if (/(^|\.)instagram\.com$/.test(host)) return SourceKind.Instagram;
  return null;
}

async function readError(response: Response): Promise<string> {
  // El 401 se traduce aqui: el servicio dice "falta la llave", que es exacto
  // desde su lado e inutil desde el del usuario, que si puso una.
  if (response.status === 401) {
    return "La llave del servicio no es correcta. Revisala en «Servicio de transcripcion».";
  }
  try {
    const body = (await response.json()) as { error?: string };
    return body.error ?? `error ${response.status}`;
  } catch {
    return `error ${response.status}`;
  }
}

/**
 * Plazo para *contactar* con el servicio, en ms.
 *
 * Distinto del plazo de la transcripcion entera, que es de minutos. Una
 * peticion que no llega a establecerse -- el servicio no esta levantado, o la
 * pagina va por https y el navegador bloquea una llamada a http -- puede
 * quedarse colgada sin fallar nunca. Sin este plazo, pulsar "Transcribir"
 * dejaba la pantalla girando para siempre, que es peor que un error: un error
 * dice que hacer.
 */
export const PLAZO_DE_CONTACTO_MS = 8000;

/** Aborta una peticion que tarda demasiado en contestar. */
function conPlazo(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
    ? AbortSignal.timeout(ms)
    : undefined;
}

/**
 * Cabeceras de autenticacion, si hay llave.
 *
 * El servicio en el propio ordenador no pide ninguna; el publicado en
 * internet si, porque descarga lo que le digan y gasta CPU por peticion.
 */
function conLlave(token: string | undefined, base: Record<string, string>): Record<string, string> {
  return token ? { ...base, Authorization: `Bearer ${token}` } : base;
}

/** Transcribe un archivo subido por el usuario. */
export async function transcribeFile(
  file: File,
  {
    baseUrl = DEFAULT_SERVICE_URL,
    token,
    onProgress,
  }: { baseUrl?: string; token?: string; onProgress?: Progress } = {},
): Promise<TranscriptionResult> {
  onProgress?.("Enviando el audio");
  // Se pide como trabajo, igual que un enlace. Antes esta ruta esperaba con la
  // peticion abierta: con el servicio en el propio ordenador y un archivo
  // corto da igual, pero contra un servicio remoto y una pieza de tres
  // minutos son varios minutos con una palabra fija en pantalla -- justo lo
  // que no se distingue de algo colgado.
  //
  // El plazo de subida es largo porque el archivo puede serlo; lo que no
  // puede es no haberlo.
  const started = await fetch(`${baseUrl}/transcribe`, {
    method: "POST",
    body: file,
    headers: conLlave(token, {
      "Content-Type": "application/octet-stream",
      Prefer: "respond-async",
    }),
    signal: conPlazo(600_000),
  });
  if (!started.ok) throw new TranscriptionError(await readError(started));
  return esperarTrabajo(started, { baseUrl, token, onProgress });
}

/**
 * Sigue un trabajo hasta que acaba, contando por donde va.
 *
 * El servicio contesta con un identificador y el estado se consulta aparte:
 * mantener abierta una peticion que dura minutos es pedirle a cualquier proxy
 * que la corte por el camino.
 */
async function esperarTrabajo(
  started: Response,
  {
    baseUrl,
    token,
    onProgress,
    pollMs = 1500,
    timeoutMs = 600_000,
  }: {
    baseUrl: string;
    token?: string;
    onProgress?: Progress;
    pollMs?: number;
    timeoutMs?: number;
  },
): Promise<TranscriptionResult> {
  const { id } = (await started.json()) as { id: string };
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    const poll = await fetch(`${baseUrl}/jobs/${id}`, {
      headers: conLlave(token, {}),
      signal: conPlazo(PLAZO_DE_CONTACTO_MS),
    });
    if (!poll.ok) throw new TranscriptionError(await readError(poll));
    const job = (await poll.json()) as {
      state: string;
      result?: unknown;
      error?: string;
      stage?: string;
      progress?: number;
    };
    if (job.state === "done") {
      onProgress?.("Leyendo las notas");
      return parseTranscription(job.result);
    }
    if (job.state === "failed") {
      throw new TranscriptionError(job.error ?? "la transcripcion fallo");
    }
    // El servicio dice en que anda y cuanto lleva; se pasa tal cual. Una
    // palabra fija quieta tres minutos no se distingue de algo colgado.
    const etapa = typeof job.stage === "string" && job.stage !== "" ? job.stage : "Transcribiendo";
    const pct =
      typeof job.progress === "number" && job.progress > 0
        ? ` ${Math.round(Math.min(1, job.progress) * 100)} %`
        : "";
    onProgress?.(etapa + pct);
  }
  throw new TranscriptionError("la transcripcion tardo demasiado");
}

/**
 * Transcribe desde un enlace.
 *
 * Usa el modo asincrono del servicio, que es como funciona el original: la
 * descarga mas la transcripcion rondan el minuto, asi que la peticion devuelve
 * un identificador y el estado se consulta aparte. Mantener la peticion abierta
 * un minuto es pedirle a cualquier proxy que la corte por el camino.
 */
export async function transcribeLink(
  url: string,
  {
    baseUrl = DEFAULT_SERVICE_URL,
    token,
    onProgress,
    pollMs = 1500,
    timeoutMs = 600_000,
  }: {
    baseUrl?: string;
    token?: string;
    onProgress?: Progress;
    pollMs?: number;
    timeoutMs?: number;
  } = {},
): Promise<TranscriptionResult> {
  onProgress?.("Descargando el audio");
  const started = await fetch(`${baseUrl}/transcribe-link`, {
    method: "POST",
    headers: conLlave(token, { "Content-Type": "application/json", Prefer: "respond-async" }),
    body: JSON.stringify({ source: url }),
    signal: conPlazo(PLAZO_DE_CONTACTO_MS),
  });
  if (!started.ok) throw new TranscriptionError(await readError(started));
  return esperarTrabajo(started, { baseUrl, token, onProgress, pollMs, timeoutMs });
}
