import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * `base` relativa, no absoluta.
 *
 * En GitHub Pages un repositorio se sirve bajo su nombre
 * (`usuario.github.io/piano/`), no en la raiz. Con la base por defecto `/`,
 * el HTML pediria `/assets/index-xxx.js` y recibiria un 404: la pagina
 * cargaria en blanco, que es el fallo clasico de publicar un SPA en Pages.
 *
 * Se usa `./` en vez de `/piano/` para no atar el build al nombre del
 * repositorio: asi el mismo `dist` funciona en Pages, en un subdirectorio
 * cualquiera y abierto desde el disco.
 */
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: { port: 5173 },
  // El motor de practica y el de senal son paquetes del propio monorepo y se
  // consumen compilados (`dist`), no en fuente: asi la app usa exactamente la
  // misma superficie publica que las pruebas, y un fallo de tipos sale en el
  // paquete que lo causa y no aqui.
  optimizeDeps: { exclude: ["@anything-piano/core", "@anything-piano/dsp"] },
  build: {
    // El nucleo de senal (CQT, extraccion) es grande y no cambia casi nunca;
    // separarlo del codigo de pantalla evita que el navegador se lo vuelva a
    // bajar cada vez que se retoca un boton.
    rollupOptions: {
      output: {
        manualChunks: {
          senal: ["@anything-piano/dsp"],
          musica: ["@anything-piano/core"],
        },
      },
    },
  },
});
