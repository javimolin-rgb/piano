import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { registerServiceWorker } from "./lib/register-sw";
import "./styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("falta #root en index.html");

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

registerServiceWorker();
