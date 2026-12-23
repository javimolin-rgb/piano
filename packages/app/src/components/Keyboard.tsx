/**
 * Teclado en pantalla.
 *
 * Sirve para dos cosas a la vez, y conviene no confundirlas:
 *
 *   1. *enseñar* que teclas espera la cancion ahora mismo, que es lo que hace
 *      utilizable el modo espera: el alumno mira abajo y ve la tecla encendida;
 *   2. *tocar*, para quien no tenga piano delante.
 *
 * Se dibuja con elementos y no en canvas, al reves que el piano roll, porque son
 * 88 elementos como mucho y solo cambian cuando cambia el acorde: aqui el DOM da
 * accesibilidad y manejo del tacto gratis, que en canvas habria que escribir.
 */

import { useCallback } from "react";
import { type Midi, noteName } from "@anything-piano/core";
import { layoutKeyboard } from "../lib/keyboard-geometry";

export interface KeyboardProps {
  lowest: Midi;
  highest: Midi;
  /** Teclas que el evento activo espera y aun no se han tocado. */
  pending: readonly Midi[];
  /** Teclas del evento activo ya resueltas. */
  satisfied: readonly Midi[];
  /** Teclas que el usuario mantiene pulsadas. */
  held: readonly Midi[];
  keyRoot: number;
  keyIsMinor: boolean;
  /**
   * Nombre en cada tecla blanca. Apagado, el teclado solo marca los Do: basta
   * para orientarse en cinco octavas y no convierte el teclado en una pared de
   * texto. Es un ajuste distinto al de los nombres de las notas que caen.
   */
  showNoteNames: boolean;
  onPress: (midi: Midi) => void;
  onRelease: (midi: Midi) => void;
}

export function Keyboard(props: KeyboardProps) {
  const { lowest, highest, pending, satisfied, held, onPress, onRelease } = props;
  const layout = layoutKeyboard(lowest, highest);

  const handleDown = useCallback(
    (midi: Midi) => (event: React.PointerEvent<HTMLButtonElement>) => {
      // Se captura el puntero para recibir el `up` aunque el dedo salga de la
      // tecla: sin esto, un deslizamiento deja la nota sonando para siempre.
      event.currentTarget.setPointerCapture(event.pointerId);
      onPress(midi);
    },
    [onPress],
  );

  const handleUp = useCallback(
    (midi: Midi) => () => onRelease(midi),
    [onRelease],
  );

  return (
    <div className="keyboard" role="group" aria-label="Teclado de piano">
      {layout.keys.map((key) => {
        const classes = ["key", key.black ? "key-black" : "key-white"];
        if (pending.includes(key.midi)) classes.push("key-pending");
        if (satisfied.includes(key.midi)) classes.push("key-satisfied");
        if (held.includes(key.midi)) classes.push("key-held");

        const name = noteName(key.midi, {
          keyRoot: props.keyRoot,
          keyIsMinor: props.keyIsMinor,
        });
        // La octava se marca siempre en los Do, aunque los nombres esten
        // apagados. Es la unica referencia que necesita el ojo para saber
        // donde esta mirando en un teclado de cinco octavas, y ponerlos todos
        // convierte el teclado en una pared de texto.
        const esDo = key.midi % 12 === 0;
        const octava = esDo ? `Do${Math.floor(key.midi / 12) - 1}` : null;
        return (
          <button
            key={key.midi}
            type="button"
            className={classes.join(" ")}
            style={{ left: `${key.x * 100}%`, width: `${key.width * 100}%` }}
            onPointerDown={handleDown(key.midi)}
            onPointerUp={handleUp(key.midi)}
            onPointerCancel={handleUp(key.midi)}
            aria-label={name}
          >
            {props.showNoteNames && !key.black ? (
              <span className="key-label">{name}</span>
            ) : octava ? (
              <span className="key-label key-octava">{octava}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
