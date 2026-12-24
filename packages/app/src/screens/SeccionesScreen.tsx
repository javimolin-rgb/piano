/**
 * Pantalla de secciones: por donde se entra a una cancion.
 *
 * El producto que se recrea no te pone a tocar la pieza entera. La trocea en
 * partes y te hace repetir cada una antes de pasar a la siguiente, y esa es
 * la diferencia entre practicar y estrellarse: una frase de dos compases se
 * aprende en tres vueltas, y la pieza entera no se aprende en ninguna.
 *
 * Por eso esta pantalla va *antes* del reproductor y no dentro de un menu.
 * Lo primero que se ve al abrir una cancion es en que parte estas, no una
 * partitura de cinco minutos cayendo desde arriba.
 */

import { useMemo } from "react";
import { Difficulty, type Section, type Song } from "@anything-piano/core";

import {
  REPETICIONES_POR_SECCION,
  type ProgresoDeCancion,
  seccionAprendida,
  seccionSiguiente,
} from "../lib/progreso";

export interface SeccionesScreenProps {
  song: Song;
  progreso: ProgresoDeCancion;
  difficulty: Difficulty;
  onDifficulty: (nivel: Difficulty) => void;
  /** Abre el reproductor: `null` es la cancion entera. */
  onPracticar: (seccion: number | null) => void;
  onBack: () => void;
}

const NIVELES: ReadonlyArray<[Difficulty, string]> = [
  [Difficulty.Easy, "Facil"],
  [Difficulty.Intermediate, "Intermedio"],
  [Difficulty.Original, "Original"],
];

/**
 * Nombre humano de la seccion.
 *
 * El nucleo las llama "Compases 3-4", que es exacto pero no se recuerda. Un
 * numero de parte si, y el rango de compases queda debajo para quien lea
 * partitura. No se inventan nombres musicales -- "Estribillo", "Estrofa" --
 * porque de una transcripcion de audio no se sabe cual es cual, y una
 * etiqueta equivocada confunde mas que un numero.
 */
function nombreDeParte(seccion: Section): string {
  return `Parte ${seccion.index + 1}`;
}

export function SeccionesScreen(props: SeccionesScreenProps) {
  const { song, progreso, onPracticar } = props;
  const secciones = song.sections;
  const siguiente = useMemo(
    () => seccionSiguiente(progreso, secciones.length),
    [progreso, secciones.length],
  );

  return (
    <div className="secciones">
      <header className="secciones-head">
        <button type="button" className="ghost" onClick={props.onBack}>
          ← Biblioteca
        </button>
        <div className="secciones-titulo">
          <h1>{song.meta.title}</h1>
          <p>
            {[song.meta.artist, `${Math.round(song.tempoBpm)} bpm`,
              `${song.timeSignature[0]}/${song.timeSignature[1]}`,
              `${secciones.length} partes`]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <div className="segmented" role="group" aria-label="Dificultad">
          {NIVELES.map(([nivel, texto]) => (
            <button
              key={nivel}
              type="button"
              className={props.difficulty === nivel ? "seg seg-on" : "seg"}
              aria-pressed={props.difficulty === nivel}
              onClick={() => props.onDifficulty(nivel)}
            >
              {texto}
            </button>
          ))}
        </div>
      </header>

      <section className="secciones-entera">
        <div>
          <h2>Cancion entera</h2>
          <p>
            Sin cortes y sin repeticiones. Tiene sentido cuando ya te sabes las
            partes: es tocar, no aprender.
          </p>
        </div>
        <button type="button" onClick={() => onPracticar(null)}>
          Tocar entera
        </button>
      </section>

      <ol className="secciones-lista">
        {secciones.map((seccion) => {
          const hechas = Math.min(REPETICIONES_POR_SECCION, progreso[seccion.index] ?? 0);
          const aprendida = seccionAprendida(progreso, seccion.index);
          const esSiguiente = siguiente === seccion.index;
          const clases = ["seccion-tarjeta"];
          if (aprendida) clases.push("seccion-hecha");
          if (esSiguiente) clases.push("seccion-siguiente");

          return (
            <li key={seccion.index}>
              <button
                type="button"
                className={clases.join(" ")}
                onClick={() => onPracticar(seccion.index)}
              >
                {esSiguiente ? <span className="seccion-marca">Siguiente</span> : null}
                {aprendida ? <span className="seccion-marca hecha">Aprendida</span> : null}
                <span className="seccion-nombre">{nombreDeParte(seccion)}</span>
                <span className="seccion-compases">{seccion.label}</span>
                {/* Las repeticiones se ven como casillas y no como un numero:
                    "dos de tres" se entiende de un vistazo, "2/3" hay que
                    leerlo. */}
                <span
                  className="seccion-vueltas"
                  aria-label={`${hechas} de ${REPETICIONES_POR_SECCION} repeticiones`}
                >
                  {Array.from({ length: REPETICIONES_POR_SECCION }, (_, i) => (
                    <span key={i} className={i < hechas ? "vuelta vuelta-on" : "vuelta"} />
                  ))}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
