/**
 * Controles de practica.
 *
 * Son las herramientas que el producto original enumera: bajar la velocidad,
 * repetir un trozo, una mano cada vez, numeros de dedo, nombres de nota, etiquetas
 * de acorde y el modo espera. Estan todas juntas aqui porque el alumno las toca
 * *mientras* practica, no antes: la mitad del valor de la app esta en poder
 * bajar a 0,5x y aislar la izquierda sin salir de la pantalla ni perder el sitio.
 */

import {
  Difficulty,
  HandFilter,
  PracticeMode,
  type Section,
} from "@anything-piano/core";

export interface ControlsProps {
  mode: PracticeMode;
  handFilter: HandFilter;
  difficulty: Difficulty;
  speed: number;
  loop: boolean;
  sectionIndex: number | null;
  sections: readonly Section[];
  showFingers: boolean;
  showNoteNames: boolean;
  /** Nombres en **las teclas**, no en las notas que caen: son dos cosas. */
  nombresEnTeclado: boolean;
  showChords: boolean;
  onChange: (patch: {
    mode?: PracticeMode;
    handFilter?: HandFilter;
    difficulty?: Difficulty;
    speed?: number;
    loop?: boolean;
    sectionIndex?: number | null;
  }) => void;
  onToggleView: (patch: {
    showFingers?: boolean;
    showNoteNames?: boolean;
    nombresEnTeclado?: boolean;
    showChords?: boolean;
  }) => void;
}

/** Velocidades ofrecidas. Son fracciones redondas, que es como se piensa. */
const SPEEDS = [0.25, 0.5, 0.75, 1] as const;

const MODE_LABEL: Record<PracticeMode, string> = {
  [PracticeMode.Wait]: "Espera",
  [PracticeMode.Follow]: "Seguir",
  [PracticeMode.Listen]: "Escuchar",
};

const MODE_HELP: Record<PracticeMode, string> = {
  [PracticeMode.Wait]: "La cancion se detiene hasta que tocas la nota correcta.",
  [PracticeMode.Follow]: "La cancion no se detiene; se anota lo que fallas.",
  [PracticeMode.Listen]: "La app toca y tu escuchas.",
};

const HAND_LABEL: Record<HandFilter, string> = {
  [HandFilter.Both]: "Dos manos",
  [HandFilter.LeftOnly]: "Izquierda",
  [HandFilter.RightOnly]: "Derecha",
};

const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  [Difficulty.Easy]: "Facil",
  [Difficulty.Intermediate]: "Intermedio",
  [Difficulty.Original]: "Original",
};

const DIFFICULTY_HELP: Record<Difficulty, string> = {
  [Difficulty.Easy]: "Solo la voz principal de cada mano.",
  [Difficulty.Intermediate]: "Se anade la segunda voz mas informativa.",
  [Difficulty.Original]: "Todas las notas de la transcripcion.",
};

export function Controls(props: ControlsProps) {
  const { onChange, onToggleView } = props;

  return (
    <div className="controls">
      <fieldset className="control-group">
        <legend>Modo</legend>
        <div className="segmented">
          {(Object.keys(MODE_LABEL) as PracticeMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              className={mode === props.mode ? "seg seg-on" : "seg"}
              onClick={() => onChange({ mode })}
              title={MODE_HELP[mode]}
            >
              {MODE_LABEL[mode]}
            </button>
          ))}
        </div>
        <p className="control-help">{MODE_HELP[props.mode]}</p>
      </fieldset>

      <fieldset className="control-group">
        <legend>Manos</legend>
        <div className="segmented">
          {(Object.keys(HAND_LABEL) as HandFilter[]).map((hand) => (
            <button
              key={hand}
              type="button"
              className={hand === props.handFilter ? "seg seg-on" : "seg"}
              onClick={() => onChange({ handFilter: hand })}
            >
              {HAND_LABEL[hand]}
            </button>
          ))}
        </div>
        <p className="control-help">
          La mano que no practicas la toca la app, para que la pieza siga
          sonando entera.
        </p>
      </fieldset>

      <fieldset className="control-group">
        <legend>Dificultad</legend>
        <div className="segmented">
          {(Object.keys(DIFFICULTY_LABEL) as Difficulty[]).map((level) => (
            <button
              key={level}
              type="button"
              className={level === props.difficulty ? "seg seg-on" : "seg"}
              onClick={() => onChange({ difficulty: level })}
              title={DIFFICULTY_HELP[level]}
            >
              {DIFFICULTY_LABEL[level]}
            </button>
          ))}
        </div>
        <p className="control-help">{DIFFICULTY_HELP[props.difficulty]}</p>
      </fieldset>

      <fieldset className="control-group">
        <legend>Velocidad</legend>
        <div className="segmented">
          {SPEEDS.map((speed) => (
            <button
              key={speed}
              type="button"
              className={speed === props.speed ? "seg seg-on" : "seg"}
              onClick={() => onChange({ speed })}
            >
              {speed === 1 ? "1x" : `${speed}x`}
            </button>
          ))}
        </div>
        <p className="control-help">
          Las ventanas de acierto se ensanchan al bajar la velocidad: a 0,5x hay
          el doble de margen, porque el objetivo es practicar, no afinar el
          cronometro.
        </p>
      </fieldset>

      <fieldset className="control-group">
        <legend>Seccion</legend>
        <select
          value={props.sectionIndex ?? ""}
          onChange={(event) =>
            onChange({
              sectionIndex: event.target.value === "" ? null : Number(event.target.value),
            })
          }
        >
          <option value="">Cancion entera</option>
          {props.sections.map((section) => (
            <option key={section.index} value={section.index}>
              {section.label} (compases {section.startMeasure + 1}-{section.endMeasure})
            </option>
          ))}
        </select>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={props.loop}
            onChange={(event) => onChange({ loop: event.target.checked })}
          />
          Repetir
        </label>
      </fieldset>

      <fieldset className="control-group">
        <legend>Ayudas</legend>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={props.showFingers}
            onChange={(event) => onToggleView({ showFingers: event.target.checked })}
          />
          Numeros de dedo
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={props.showNoteNames}
            onChange={(event) => onToggleView({ showNoteNames: event.target.checked })}
          />
          Nombres de nota
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={props.nombresEnTeclado}
            onChange={(event) => onToggleView({ nombresEnTeclado: event.target.checked })}
          />
          Nombres en el teclado
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={props.showChords}
            onChange={(event) => onToggleView({ showChords: event.target.checked })}
          />
          Etiquetas de acorde
        </label>
      </fieldset>
    </div>
  );
}
