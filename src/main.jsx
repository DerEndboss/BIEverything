import { createRoot } from "react-dom/client";
import "@fontsource-variable/bricolage-grotesque/standard.css";
import "@fontsource-variable/hanken-grotesk/wght.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "./app/app.css";
import App from "./app/App.jsx";

createRoot(document.getElementById("root")).render(<App />);
