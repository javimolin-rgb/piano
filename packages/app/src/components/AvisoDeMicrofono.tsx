import { useEffect, useRef, useState } from "react";

/**
 * Nivel por debajo del cual no llega ni para intentar identificar una nota.
 *
 * `micLevel` es `min(1, rms * 6)`, asi que 0,004 son unas 7e-4 de RMS. Medido
 * con el detector actual, por ahi anda el limite en una sala callada: mas abajo
 * la nota no se separa del fondo por mucho que se baje el umbral.
 */
const NADA = 0.004;

/** Se oye, pero con poco margen: identifica, aunque cualquier ruido lo tapa. */
const FLOJO = 0.02;

/**
 * Cuanto se recuerda el pico de nivel, en milisegundos.
 *
 * Mirar el nivel instantaneo no sirve: entre nota y nota baja a cero y el
 * cartel parpadearia sin parar. Lo que interesa es lo mas alto que se ha oido
 * hace poco, que es lo que el detector tuvo delante.
 */
const MEMORIA_MS = 2500;

/**
 * Margen al abrir el microfono antes de quejarse de que no se oye.
 *
 * Nada mas abrirlo no ha llegado un solo bloque todavia, de modo que el nivel
 * es cero legitimamente. Sin esta espera el primer cartel era siempre "no oigo
 * nada", incluso con el piano sonando fuerte: una falsa alarma que aparecia en
 * el peor momento, el de ponerse a tocar.
 */
const MARGEN_AL_ABRIR_MS = 2000;

export interface AvisoDeMicrofonoProps {
  activo: boolean;
  nivel: number;
}

/**
 * Dice en voz alta por que el microfono no esta oyendo.
 *
 * Antes no habia nada de esto: con el microfono abierto y el piano demasiado
 * lejos, la app no daba ninguna senal -- ni fallo, ni aviso -- y desde fuera
 * era indistinguible de que estuviera rota. Con el indicador, lo que antes era
 * "no funciona" pasa a ser "acerca la tableta", que tiene arreglo.
 */
export function AvisoDeMicrofono({ activo, nivel }: AvisoDeMicrofonoProps): JSX.Element | null {
  const [pico, setPico] = useState(0);
  const picoRef = useRef({ valor: 0, cuando: 0 });
  const [esperando, setEsperando] = useState(true);
  const desdeRef = useRef(0);

  useEffect(() => {
    if (!activo) {
      setEsperando(true);
      return undefined;
    }
    desdeRef.current = Date.now();
    setEsperando(true);
    const t = setTimeout(() => setEsperando(false), MARGEN_AL_ABRIR_MS);
    return () => clearTimeout(t);
  }, [activo]);

  useEffect(() => {
    if (!activo) {
      picoRef.current = { valor: 0, cuando: 0 };
      setPico(0);
      return;
    }
    const ahora = Date.now();
    const actual = picoRef.current;
    const caducado = ahora - actual.cuando > MEMORIA_MS;
    if (nivel >= actual.valor || caducado) {
      picoRef.current = { valor: nivel, cuando: ahora };
      // Redondeado para no repintar por centesimas que nadie ve.
      setPico((previo) => (Math.abs(previo - nivel) > 0.004 ? nivel : previo));
    }
  }, [activo, nivel]);

  if (!activo) return null;

  // Mientras dura el margen inicial no se afirma nada: se dice que escucha.
  if (esperando && pico < NADA) {
    return (
      <p className="mic-aviso mic-aviso-espera">
        <span className="mic-punto" aria-hidden="true" />
        Escuchando…
      </p>
    );
  }

  const estado = pico < NADA ? "nada" : pico < FLOJO ? "flojo" : "bien";
  if (estado === "bien") {
    return (
      <p className="mic-aviso mic-aviso-bien">
        <span className="mic-punto" aria-hidden="true" />
        Te escucho bien.
      </p>
    );
  }
  return (
    <p className={`mic-aviso mic-aviso-${estado}`}>
      <span className="mic-punto" aria-hidden="true" />
      {estado === "nada"
        ? "No oigo nada. Mira que el microfono no este tapado y que no lo tenga cogido otra app."
        : "Te oigo muy flojo. Acerca la tableta al piano, o toca un poco mas fuerte."}
    </p>
  );
}
