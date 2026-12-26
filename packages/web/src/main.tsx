import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { loadToken } from "./token.ts";
import "./index.css";

const root = document.getElementById("root");
// Runs once, here: loadToken also clears the token from the address bar.
const token = loadToken();
if (root === null) throw new Error("missing #root");
createRoot(root).render(
  <StrictMode>
    <App token={token} />
  </StrictMode>,
);
