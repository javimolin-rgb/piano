/**
 * Registro del service worker.
 *
 * Se hace **despues** de pintar, no antes: registrar un service worker lanza
 * la descarga del precache, y hacerlo durante el arranque compite con los
 * recursos que la primera pantalla necesita. La app no depende de el para
 * funcionar; solo para abrir sin red la proxima vez.
 */

/** Ruta del service worker, relativa a donde este la app. */
const SW_URL = new URL("sw.js", document.baseURI).href;

export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  // En desarrollo estorba: dejaria en cache los modulos que Vite recarga en
  // caliente, y los cambios dejarian de verse.
  if (import.meta.env.DEV) return;

  window.addEventListener("load", () => {
    void navigator.serviceWorker.register(SW_URL, { scope: "./" }).catch(() => {
      // Que falle no rompe nada: la app sigue funcionando con red.
    });
  });
}

/**
 * Si la app se esta ejecutando instalada en la pantalla de inicio.
 *
 * iOS no implementa `display-mode: standalone` en todas las versiones, asi que
 * se comprueba tambien la propiedad propia de Safari.
 */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const iosStandalone = (window.navigator as { standalone?: boolean }).standalone === true;
  return iosStandalone || window.matchMedia("(display-mode: standalone)").matches;
}
