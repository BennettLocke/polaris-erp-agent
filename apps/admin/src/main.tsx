import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/tokens.generated.css";
import "./styles.css";
import "./components/business/sales-create/sales-workspace.css";

createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
