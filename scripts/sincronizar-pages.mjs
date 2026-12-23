/**
 * Copia la app compilada a la raiz del repositorio.
 *
 * GitHub Pages ofrece dos formas de publicar: desde una rama, que pasa el
 * repositorio por Jekyll y sirve su raiz, o desde un flujo de trabajo, que
 * sirve lo que el flujo suba. Cual de las dos esta activa es un ajuste del
 * repositorio, y mientras siga en la primera, las dos se disparan en cada
 * subida y publica la que termine la ultima: la pagina sale app o README segun
 * quien gane la carrera. Se comprobo subiendo dos veces y salio una de cada.
 *
 * Teniendo la app tambien en la raiz, gana quien gane se sirve la app. El
 * `.nojekyll` evita que Jekyll toque nada. Esto sobra en cuanto el ajuste del
 * repositorio pase a "GitHub Actions" -- entonces basta con borrar los
 * archivos copiados, este script y su llamada en `build`.
 *
 * Que lo haga la compilacion, y no una copia a mano, es lo que impide que la
 * raiz se quede con una version vieja de la app sin que nadie se entere.
 */

import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const origen = join(raiz, "packages/app/dist");

// Los nombres llevan huella del contenido, asi que sin borrar antes la carpeta
// se iria llenando con los restos de cada compilacion.
await rm(join(raiz, "assets"), { recursive: true, force: true });
await mkdir(join(raiz, "assets"), { recursive: true });
await cp(origen, raiz, { recursive: true });
await writeFile(join(raiz, ".nojekyll"), "");

console.log("app copiada a la raiz para Pages");
