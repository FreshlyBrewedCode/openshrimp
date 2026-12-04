import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { loadFonts } from "./render/fonts.ts";
import "./styles.css";

// Layout measures text, so the fonts load before the first render.
await loadFonts();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
