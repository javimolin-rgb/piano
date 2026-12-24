/**
 * Buscar una cancion escribiendo su nombre.
 *
 * Dos capas, y la de abajo no depende de nadie. En cuanto hay texto escrito se
 * ensenan los enlaces a cada plataforma, que son URLs construidas aqui mismo:
 * no hace falta preguntarle a ningun servicio, asi que no hay nada que pueda
 * fallar. Encima, si el catalogo contesta, se ofrecen las versiones concretas
 * para elegir interprete, que es lo que hace que los enlaces acierten.
 *
 * Se busca mientras se escribe, con una pausa de por medio: una peticion por
 * tecla gastaria el limite del catalogo en una frase y ensenaria resultados de
 * "cla", "clai", "clair" que nadie llega a leer. Cada busqueda nueva cancela la
 * anterior, para que no gane la que conteste mas tarde y deje en pantalla
 * resultados de un texto que ya no esta escrito.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import {
  buscarCanciones,
  type CancionEncontrada,
  type EnlaceDePlataforma,
  enlacesDePlataformas,
  ErrorDeBusqueda,
} from "../lib/buscar-canciones";

export interface BuscadorDeCancionesProps {
  /** Importar esta cancion a traves del servicio. `null` si no se puede. */
  onImportar: ((cancion: CancionEncontrada) => void) | null;
  ocupado: boolean;
}

/** Lo que se espera a que el usuario pare de escribir, en milisegundos. */

function duracion(segundos: number | null): string {
  if (segundos === null) return "";
  const m = Math.floor(segundos / 60);
  return `${m}:${String(segundos % 60).padStart(2, "0")}`;
}

function Plataformas({ enlaces }: { enlaces: EnlaceDePlataforma[] }) {
  return (
    <ul className="plataformas">
      {enlaces.map((e) => (
        <li key={e.plataforma}>
          <a href={e.url} target="_blank" rel="noreferrer noopener">
            {e.plataforma}
          </a>
        </li>
      ))}
    </ul>
  );
}

export function BuscadorDeCanciones({ onImportar, ocupado }: BuscadorDeCancionesProps) {
  const [texto, setTexto] = useState("");
  const [resultados, setResultados] = useState<CancionEncontrada[] | null>(null);
  const [buscando, setBuscando] = useState(false);
  const [fallo, setFallo] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /**
   * Lo ya buscado, para no volver a pedirlo.
   *
   * Vale sobre todo al corregir una palabra y volver a la de antes, que es lo
   * normal al buscar un titulo que no se recuerda entero.
   */
  const cacheRef = useRef(new Map<string, CancionEncontrada[]>());

  /**
   * Se busca al pulsar, no al teclear.
   *
   * El catalogo admite **una consulta por segundo** y contesta 503 en cuanto
   * se pasa. Buscando mientras se escribe, "River flows in you" gastaba una
   * consulta por cada pausa entre palabras y casi todas volvian con el
   * catalogo ocupado: la busqueda parecia rota cuando lo que estaba era
   * agotada. Un boton gasta una por intento. El producto original tambien
   * busca al pulsar, con la tecla de lupa del teclado.
   */
  const buscar = useCallback(() => {
    const consulta = texto.trim();
    if (!consulta) return;

    abortRef.current?.abort();
    const enCache = cacheRef.current.get(consulta.toLowerCase());
    if (enCache) {
      setResultados(enCache);
      setFallo(null);
      setBuscando(false);
      return;
    }

    const control = new AbortController();
    abortRef.current = control;
    setBuscando(true);
    setFallo(null);

    buscarCanciones(consulta, { signal: control.signal })
      .then((lista) => {
        if (control.signal.aborted) return;
        cacheRef.current.set(consulta.toLowerCase(), lista);
        setResultados(lista);
        setBuscando(false);
      })
      .catch((error: unknown) => {
        // Una cancelacion no se ensena: la provoco el propio usuario al
        // buscar otra cosa, y el estado lo fijara la busqueda que la
        // sustituye.
        if (control.signal.aborted) return;
        setBuscando(false);
        setResultados(null);
        setFallo(
          error instanceof ErrorDeBusqueda
            ? error.message
            : "No se pudo buscar en el catalogo.",
        );
      });
  }, [texto]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const consulta = texto.trim();

  return (
    <section className="import-panel">
      <h2>Buscar una cancion</h2>
      <p>Escribe el nombre y se busca en las plataformas.</p>
      <form
        className="import-row"
        onSubmit={(event) => {
          event.preventDefault();
          buscar();
        }}
      >
        <input
          type="search"
          value={texto}
          placeholder="Clair de Lune, Yesterday, River Flows in You…"
          disabled={ocupado}
          onChange={(event) => {
            setTexto(event.target.value);
            // Lo de la busqueda anterior deja de valer en cuanto cambia el
            // texto: ensenar versiones de otra cancion mientras se escribe
            // esta es peor que no ensenar nada.
            setResultados(null);
            setFallo(null);
          }}
          aria-label="Nombre de la cancion"
        />
        <button type="submit" disabled={ocupado || !texto.trim() || buscando}>
          Buscar
        </button>
      </form>

      {consulta ? (
        <div className="busqueda-directa">
          <p className="muted">Buscar «{consulta}» en:</p>
          <Plataformas enlaces={enlacesDePlataformas(consulta)} />
        </div>
      ) : null}

      {buscando ? (
        <p className="progress" role="status">
          <span className="spinner" aria-hidden="true" /> Buscando versiones…
        </p>
      ) : null}

      {fallo ? (
        <p className="notice" role="status">
          {fallo} Los enlaces de arriba funcionan igual.
        </p>
      ) : null}

      {resultados !== null && resultados.length === 0 && !buscando ? (
        <p className="muted">
          El catalogo no conoce «{consulta}», pero los enlaces de arriba sirven
          igual.
        </p>
      ) : null}

      {resultados && resultados.length > 0 ? (
        <>
          <p className="muted">Versiones concretas, para afinar la busqueda:</p>
          <ul className="resultados">
            {resultados.map((c) => (
              <li key={c.id} className="resultado">
                <div className="resultado-datos">
                  <strong>{c.titulo}</strong>
                  <span className="muted">
                    {c.artista}
                    {c.album ? ` · ${c.album}` : ""}
                    {c.duracionSec !== null ? ` · ${duracion(c.duracionSec)}` : ""}
                  </span>
                  <Plataformas enlaces={enlacesDePlataformas(c.titulo, c.artista)} />
                </div>
                {onImportar ? (
                  <button type="button" disabled={ocupado} onClick={() => onImportar(c)}>
                    Importar
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {consulta && !onImportar ? (
        <p className="notice">
          Desde aqui solo se puede abrir la cancion en cada plataforma: ninguna
          deja que una pagina se descargue su audio, y eso no se arregla con mas
          codigo. Para convertirla en partitura, baja el audio y subelo como
          archivo, o arranca el servicio de transcripcion en un ordenador y entra
          desde el.
        </p>
      ) : null}
    </section>
  );
}
