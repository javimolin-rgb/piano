/**
 * Marcador de la sesion.
 *
 * Lo que se enseña y lo que no es una decision de producto. Se enseña el acierto
 * y lo que falta; *no* se enseña una puntuacion que premie la rapidez, porque el
 * modo espera existe precisamente para quitarle la prisa a quien aprende. El
 * desfase medio sale con signo porque "te adelantas" y "te retrasas" se corrigen
 * de forma distinta, y un valor absoluto no diria cual de las dos.
 */

import { TimingGrade, type PracticeState } from "@anything-piano/core";

const GRADE_LABEL: Record<TimingGrade, string> = {
  [TimingGrade.Perfect]: "Perfecto",
  [TimingGrade.Great]: "Muy bien",
  [TimingGrade.Good]: "Bien",
  [TimingGrade.Late]: "Tarde",
  [TimingGrade.Miss]: "Fallo",
};

export function Hud({ state }: { state: PracticeState }) {
  const { stats } = state;
  const judged = stats.notesHit + stats.notesMissed;
  const accuracy = judged > 0 ? Math.round((stats.notesHit / judged) * 100) : 100;
  const ahead = stats.meanDeltaMs < 0;

  return (
    <div className="hud">
      <div className="hud-main">
        <div className="hud-stat">
          <span className="hud-value">{accuracy}%</span>
          <span className="hud-label">acierto</span>
        </div>
        <div className="hud-stat">
          <span className="hud-value">
            {stats.notesHit}
            <span className="hud-dim"> / {stats.notesExpected}</span>
          </span>
          <span className="hud-label">notas</span>
        </div>
        {Math.abs(stats.meanDeltaMs) >= 1 ? (
          <div className="hud-stat">
            <span className="hud-value">
              {ahead ? "-" : "+"}
              {Math.abs(Math.round(stats.meanDeltaMs))} ms
            </span>
            <span className="hud-label">{ahead ? "te adelantas" : "te retrasas"}</span>
          </div>
        ) : null}
        {stats.notesExtra > 0 ? (
          <div className="hud-stat">
            <span className="hud-value hud-warn">{stats.notesExtra}</span>
            <span className="hud-label">de mas</span>
          </div>
        ) : null}
      </div>

      <div className="hud-grades">
        {(Object.keys(GRADE_LABEL) as TimingGrade[])
          .filter((grade) => (stats.grades[grade] ?? 0) > 0)
          .map((grade) => (
            <span key={grade} className={`grade grade-${grade}`}>
              {GRADE_LABEL[grade]} {stats.grades[grade]}
            </span>
          ))}
      </div>

      {state.isWaiting ? (
        <p className="hud-waiting" role="status">
          Esperando a que toques
          {state.pendingMidis.length > 1 ? " el acorde" : " la nota"}
        </p>
      ) : null}
    </div>
  );
}
