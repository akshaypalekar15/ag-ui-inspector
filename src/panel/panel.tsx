import { createRoot } from "react-dom/client";
import App from "./App";
import "./panel.css";

const container = document.getElementById("root");
if (!container) throw new Error("AG-UI Inspector root element is missing");

createRoot(container).render(<App />);
