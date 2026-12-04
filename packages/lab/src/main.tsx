import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { detectHub } from "./device/served.ts";
import { App } from "./App.tsx";
import { loadFonts } from "./render/fonts.ts";
import "./styles.css";

// Layout measures text, so the fonts load before the first render; and whether a hub served
// this page decides the simulator's source.
await Promise.all([loadFonts(), detectHub()]);
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
