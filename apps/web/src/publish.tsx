import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/base.css";
import PublishScreen from "./features/camera/PublishScreen";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PublishScreen />
  </StrictMode>,
);
