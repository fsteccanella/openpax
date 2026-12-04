import { defineModule } from "../module.js";
import { widgetRoutes } from "./routes.js";

export { buildPublicWidgetConfig } from "./service.js";

export const widgetModule = defineModule({
  name: "widget",
  routes: widgetRoutes,
});
