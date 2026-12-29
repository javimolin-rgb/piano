/**
 * Lector de ficheros MIDI estandar (SMF).
 *
 * Un MIDI no se parece en nada a transcribir audio: las notas ya estan, con su
 * altura exacta y su duracion exacta. No hay nada que detectar ni en lo que
 * equivocarse, asi que esta via no necesita ni el servicio de transcripcion ni
 * un ordenador encendido -- se lee entera en la tableta.
 *
 * Se implementa a mano, sin dependencias, porque el formato cabe en un fichero
 * y asi `packages/core` sigue sin traer nada de fuera.
 */

import type { RawNote, Seconds, TranscriptionResult } from "./types.js";

/** Canal de percusion en General MIDI. En un piano no pinta nada. */
const CANAL_PERCUSION = 9;

/** Tempo por defecto del formato cuando el fichero no trae ninguno: 120 bpm. */
const US_POR_NEGRA_POR_DEFECTO = 500_000;

/** Control de pedal de resonancia, y a partir de que valor cuenta como pisado. */
const CC_PEDAL = 64;
const PEDAL_PISADO = 64;

export interface MidiFileInfo {
  /** Nombre que el fichero se da a si mismo, si trae alguno. */
  nombre: string | null;
  /** Numero de pistas que traia, antes de mezclarlas. */
  pistas: number;
  /** Formato SMF: 0 una pista, 1 varias simultaneas, 2 varias independientes. */
  formato: number;
}

export class MidiFileError extends Error {}

/** Lectura secuencial con control de limites: un fichero cortado no es raro. */
class Lector {
  private pos = 0;

  constructor(private readonly datos: Uint8Array) {}

  get agotado(): boolean {
    return this.pos >= this.datos.length;
  }

  get posicion(): number {
    return this.pos;
  }

  saltar(n: number): void {
    this.exigir(n);
    this.pos += n;
  }

  /** Devuelve un byte ya leido. Lo necesita el estado heredado: hay que leer
   *  el byte para saber si es estado o dato, y si es dato hay que releerlo. */
  retroceder(): void {
    if (this.pos === 0) throw new MidiFileError("no se puede retroceder del principio");
    this.pos -= 1;
  }

  byte(): number {
    this.exigir(1);
    return this.datos[this.pos++]!;
  }

  uint16(): number {
    return (this.byte() << 8) | this.byte();
  }

  uint32(): number {
    // Sin desplazamientos: `<< 24` en JavaScript da negativo a partir de 2^31.
    return this.byte() * 0x1000000 + this.byte() * 0x10000 + this.byte() * 0x100 + this.byte();
  }

  bytes(n: number): Uint8Array {
    this.exigir(n);
    const trozo = this.datos.subarray(this.pos, this.pos + n);
    this.pos += n;
    return trozo;
  }

  texto(n: number): string {
    let s = "";
    for (const b of this.bytes(n)) s += String.fromCharCode(b);
    return s;
  }

  /**
   * Cantidad de longitud variable: siete bits utiles por byte, el octavo dice
   * si sigue. Es como se codifican los tiempos entre eventos.
   */
  variable(): number {
    let valor = 0;
    for (let i = 0; i < 4; i += 1) {
      const b = this.byte();
      valor = (valor << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) return valor;
    }
    throw new MidiFileError("numero de longitud variable sin terminar");
  }

  private exigir(n: number): void {
    if (this.pos + n > this.datos.length) {
      throw new MidiFileError("el fichero MIDI se acaba antes de tiempo");
    }
  }
}

interface EventoDeTempo {
  tick: number;
  usPorNegra: number;
}

interface NotaEnTicks {
  midi: number;
  inicio: number;
  fin: number;
  velocity: number;
}

/** Una pista ya leida, todavia en ticks. */
interface Pista {
  notas: NotaEnTicks[];
  tempos: EventoDeTempo[];
  pedal: Array<{ tick: number; pisado: boolean }>;
  compas: Array<{ tick: number; numerador: number; denominador: number }>;
  tonalidad: Array<{ tick: number; sostenidos: number; menor: boolean }>;
  nombre: string | null;
  ultimoTick: number;
}

function leerPista(lector: Lector, longitud: number): Pista {
  const finDeLaPista = lector.posicion + longitud;
  const pista: Pista = {
    notas: [],
    tempos: [],
    pedal: [],
    compas: [],
    tonalidad: [],
    nombre: null,
    ultimoTick: 0,
  };

  // Notas sonando, por canal y altura. Es una pila y no un solo valor porque
  // un fichero puede volver a pulsar una tecla antes de soltarla, y entonces
  // el primer "soltar" cierra la primera pulsacion, no las dos.
  const sonando = new Map<number, Array<{ tick: number; velocity: number }>>();
  let tick = 0;
  let estadoPrevio = 0;

  while (lector.posicion < finDeLaPista) {
    tick += lector.variable();

    let estado = lector.byte();
    if ((estado & 0x80) === 0) {
      // Estado heredado: un evento puede omitir su byte de estado y reusar el
      // del anterior. Muchos ficheros lo hacen en pasajes rapidos, y sin esto
      // se leen como basura desde la primera nota. El byte que acabamos de
      // leer no era el estado sino el primer dato, asi que se devuelve.
      if (estadoPrevio === 0) {
        throw new MidiFileError("evento sin estado al principio de la pista");
      }
      lector.retroceder();
      estado = estadoPrevio;
    } else if (estado === 0xff) {
      const tipo = lector.byte();
      const n = lector.variable();
      leerMeta(pista, tipo, lector, n, tick);
      continue;
    } else if (estado === 0xf0 || estado === 0xf7) {
      lector.saltar(lector.variable());
      // Un sysex corta el estado heredado.
      estadoPrevio = 0;
      continue;
    }

    estadoPrevio = estado;
    manejarCanal(pista, sonando, estado, lector.byte(), lector, tick);
  }

  pista.ultimoTick = tick;
  // Notas que se quedaron sin soltar: se cierran al final de la pista. Pasa en
  // ficheros exportados a medias, y dejarlas fuera perderia notas de verdad.
  for (const [clave, pilas] of sonando) {
    const midi = clave & 0x7f;
    for (const pendiente of pilas) {
      pista.notas.push({
        midi,
        inicio: pendiente.tick,
        fin: tick,
        velocity: pendiente.velocity,
      });
    }
  }
  return pista;
}

function manejarCanal(
  pista: Pista,
  sonando: Map<number, Array<{ tick: number; velocity: number }>>,
  estado: number,
  dato1: number,
  lector: Lector,
  tick: number,
): void {
  const tipo = estado & 0xf0;
  const canal = estado & 0x0f;

  if (tipo === 0xc0 || tipo === 0xd0) return; // un solo dato, no interesa

  const dato2 = lector.byte();

  if (tipo === 0x90 || tipo === 0x80) {
    if (canal === CANAL_PERCUSION) return;
    const clave = (canal << 7) | dato1;
    const pila = sonando.get(clave) ?? [];
    // Un "note on" con velocidad 0 es la forma habitual de soltar una tecla:
    // permite encadenar notas con el estado heredado, sin repetir el 0x80.
    const esSoltar = tipo === 0x80 || dato2 === 0;
    if (esSoltar) {
      const pendiente = pila.shift();
      if (pendiente !== undefined) {
        pista.notas.push({
          midi: dato1,
          inicio: pendiente.tick,
          fin: tick,
          velocity: pendiente.velocity,
        });
        if (pila.length === 0) sonando.delete(clave);
        else sonando.set(clave, pila);
      }
    } else {
      pila.push({ tick, velocity: dato2 });
      sonando.set(clave, pila);
    }
    return;
  }

  if (tipo === 0xb0 && dato1 === CC_PEDAL) {
    pista.pedal.push({ tick, pisado: dato2 >= PEDAL_PISADO });
  }
}

function leerMeta(pista: Pista, tipo: number, lector: Lector, n: number, tick: number): void {
  if (tipo === 0x51 && n === 3) {
    const a = lector.byte();
    const b = lector.byte();
    const c = lector.byte();
    pista.tempos.push({ tick, usPorNegra: (a << 16) | (b << 8) | c });
    return;
  }
  if (tipo === 0x58 && n >= 2) {
    const numerador = lector.byte();
    const potencia = lector.byte();
    lector.saltar(n - 2);
    pista.compas.push({ tick, numerador, denominador: 2 ** potencia });
    return;
  }
  if (tipo === 0x59 && n >= 2) {
    // Sostenidos con signo: -7 son siete bemoles.
    const bruto = lector.byte();
    const sostenidos = bruto > 127 ? bruto - 256 : bruto;
    const menor = lector.byte() === 1;
    lector.saltar(n - 2);
    pista.tonalidad.push({ tick, sostenidos, menor });
    return;
  }
  if (tipo === 0x03 && pista.nombre === null) {
    pista.nombre = lector.texto(n).trim() || null;
    return;
  }
  lector.saltar(n);
}

/**
 * Convierte ticks a segundos respetando los cambios de tempo.
 *
 * Un MIDI puede cambiar de tempo tantas veces como quiera, asi que no vale
 * multiplicar por una constante: hay que ir tramo a tramo. Devuelve una
 * funcion para no recorrer la lista en cada nota.
 */
function conversorDeTiempo(
  tempos: EventoDeTempo[],
  ticksPorNegra: number,
): (tick: number) => Seconds {
  const ordenados = [...tempos].sort((a, b) => a.tick - b.tick);
  if (ordenados.length === 0 || ordenados[0]!.tick > 0) {
    ordenados.unshift({ tick: 0, usPorNegra: US_POR_NEGRA_POR_DEFECTO });
  }

  // Segundos acumulados al principio de cada tramo.
  const inicios: number[] = [0];
  for (let i = 1; i < ordenados.length; i += 1) {
    const anterior = ordenados[i - 1]!;
    const ticks = ordenados[i]!.tick - anterior.tick;
    inicios.push(inicios[i - 1]! + (ticks / ticksPorNegra) * (anterior.usPorNegra / 1e6));
  }

  return (tick: number): Seconds => {
    let i = ordenados.length - 1;
    while (i > 0 && ordenados[i]!.tick > tick) i -= 1;
    const tramo = ordenados[i]!;
    return inicios[i]! + ((tick - tramo.tick) / ticksPorNegra) * (tramo.usPorNegra / 1e6);
  };
}

export interface MidiLeido {
  transcription: TranscriptionResult;
  info: MidiFileInfo;
}

/**
 * Lee un fichero MIDI y lo deja en la misma forma que produce el transcriptor,
 * para que siga por la tuberia de siempre: manos, partes y digitacion.
 */
export function parseMidiFile(datos: Uint8Array): MidiLeido {
  const lector = new Lector(datos);

  if (lector.texto(4) !== "MThd") {
    throw new MidiFileError("esto no es un fichero MIDI: le falta la cabecera MThd");
  }
  const cabecera = lector.uint32();
  const formato = lector.uint16();
  const nPistas = lector.uint16();
  const division = lector.uint16();
  if (cabecera > 6) lector.saltar(cabecera - 6);

  let ticksPorNegra: number;
  if ((division & 0x8000) === 0) {
    ticksPorNegra = division;
    if (ticksPorNegra === 0) throw new MidiFileError("el fichero dice tener 0 ticks por negra");
  } else {
    // Division SMPTE: fotogramas por segundo y ticks por fotograma. Se pasa a
    // un equivalente en ticks por negra para no tener dos caminos de tiempo.
    const fps = 256 - (division >> 8);
    const porFotograma = division & 0xff;
    ticksPorNegra = (fps * porFotograma * US_POR_NEGRA_POR_DEFECTO) / 1e6;
  }

  const pistas: Pista[] = [];
  while (!lector.agotado && pistas.length < nPistas) {
    const marca = lector.texto(4);
    const longitud = lector.uint32();
    if (marca !== "MTrk") {
      // Trozo desconocido: el formato dice que se ignore, no que se falle.
      lector.saltar(longitud);
      continue;
    }
    pistas.push(leerPista(lector, longitud));
  }
  if (pistas.length === 0) throw new MidiFileError("el fichero MIDI no trae ninguna pista");

  const tempos = pistas.flatMap((p) => p.tempos);
  const aSegundos = conversorDeTiempo(tempos, ticksPorNegra);

  const notes: RawNote[] = [];
  for (const pista of pistas) {
    for (const n of pista.notas) {
      if (n.fin <= n.inicio) continue;
      notes.push({
        midi: n.midi,
        onsetSec: aSegundos(n.inicio),
        offsetSec: aSegundos(n.fin),
        velocity: n.velocity,
        // Un MIDI no estima nada: la nota es la que pone el fichero.
        confidence: 1,
      });
    }
  }
  notes.sort((a, b) => a.onsetSec - b.onsetSec || a.midi - b.midi);
  if (notes.length === 0) throw new MidiFileError("el fichero MIDI no trae ninguna nota de piano");

  const compas = pistas.flatMap((p) => p.compas).sort((a, b) => a.tick - b.tick)[0];
  const tonalidad = pistas.flatMap((p) => p.tonalidad).sort((a, b) => a.tick - b.tick)[0];

  // Pedal: se emparejan pisar y soltar en orden.
  const pedalEventos = pistas.flatMap((p) => p.pedal).sort((a, b) => a.tick - b.tick);
  const sustainPedal: Array<[Seconds, Seconds]> = [];
  let pisadoDesde: number | null = null;
  for (const e of pedalEventos) {
    if (e.pisado && pisadoDesde === null) pisadoDesde = e.tick;
    else if (!e.pisado && pisadoDesde !== null) {
      sustainPedal.push([aSegundos(pisadoDesde), aSegundos(e.tick)]);
      pisadoDesde = null;
    }
  }
  if (pisadoDesde !== null) {
    const ultimo = Math.max(...pistas.map((p) => p.ultimoTick));
    sustainPedal.push([aSegundos(pisadoDesde), aSegundos(ultimo)]);
  }

  const usPorNegra =
    [...tempos].sort((a, b) => a.tick - b.tick)[0]?.usPorNegra ?? US_POR_NEGRA_POR_DEFECTO;

  return {
    transcription: {
      notes,
      tempoBpm: 60_000_000 / usPorNegra,
      timeSignature: compas ? [compas.numerador, compas.denominador] : [4, 4],
      // Las notas ya vienen colocadas respecto al principio del fichero.
      downbeatOffsetSec: 0,
      ...tonalidadDe(tonalidad),
      sustainPedal,
      model: "midi-file",
    },
    info: {
      nombre: pistas.find((p) => p.nombre)?.nombre ?? null,
      pistas: pistas.length,
      formato,
    },
  };
}

/**
 * Tonica y modo a partir de la armadura del fichero.
 *
 * Sin armadura se deja Do mayor y que lo estime el constructor de la cancion,
 * que para eso mira las notas. Con armadura se respeta: lo que pone el fichero
 * es mejor dato que una estimacion.
 */
function tonalidadDe(
  armadura: { sostenidos: number; menor: boolean } | undefined,
): { keyRoot: number; keyIsMinor: boolean } {
  if (!armadura) return { keyRoot: 0, keyIsMinor: false };
  // Cada sostenido sube una quinta (7 semitonos); cada bemol baja una.
  const mayor = (((armadura.sostenidos * 7) % 12) + 12) % 12;
  // La relativa menor esta tres semitonos por debajo de su mayor.
  const raiz = armadura.menor ? (mayor + 9) % 12 : mayor;
  return { keyRoot: raiz, keyIsMinor: armadura.menor };
}
