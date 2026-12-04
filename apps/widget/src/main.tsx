import { render } from "preact";
import { App } from "./app.js";
import { startResizeReporting } from "./resize.js";
import { parseRoute } from "./route-parser.js";
import "./styles.css";

const route = parseRoute(window.location.pathname, window.location.search);
if (route.embedded) document.body.classList.add("embedded");
startResizeReporting(route.instanceId);
const root = document.getElementById("app");
if (root) render(<App route={route} />, root);
