import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
  // El motor de practica y el de senal son paquetes del propio monorepo y se
  // consumen compilados (`dist`), no en fuente: asi la app usa exactamente la
  // misma superficie publica que las pruebas, y un fallo de tipos sale en el
  // paquete que lo causa y no aqui.
  optimizeDeps: { exclude: ["@anything-piano/core", "@anything-piano/dsp"] },
});
