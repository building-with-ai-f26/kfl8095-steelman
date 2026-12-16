import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "virtual:prototype.css";
import "./app.css";
import "./pages.css";
import { App } from "./App.tsx";
import { Unsubscribe } from "./Unsubscribe.tsx";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* The unsubscribe page alone, so analytics never start on it (M3e-5). */}
    {/^\/unsubscribe\/?$/.test(window.location.pathname) ? <Unsubscribe /> : <App />}
  </StrictMode>,
);
