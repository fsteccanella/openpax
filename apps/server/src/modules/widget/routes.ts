import type { OpenAPIHono } from "@hono/zod-openapi";
import { createRoute } from "@hono/zod-openapi";
import { publicWidgetConfigDtoSchema } from "@openpax/shared";
import type { AppContext, AppEnv } from "../../context.js";
import { jsonResponse, slugParam } from "../../lib/openapi.js";
import { findRestaurantBySlug } from "../../lib/restaurant-lookup.js";
import { buildPublicWidgetConfig } from "./service.js";

export function widgetRoutes(app: OpenAPIHono<AppEnv>, ctx: AppContext) {
  app.openapi(
    createRoute({
      method: "get",
      path: "/api/public/v1/restaurants/{slug}/widget-config",
      tags: ["Public"],
      summary: "Everything the booking widget needs to render",
      request: { params: slugParam },
      responses: { 200: jsonResponse(publicWidgetConfigDtoSchema, "Public widget configuration") },
    }),
    async (c) => {
      const r = await findRestaurantBySlug(ctx, c.req.valid("param").slug);
      const dto = await buildPublicWidgetConfig(ctx, r);
      c.header("Cache-Control", "public, max-age=60");
      return c.json(dto, 200);
    },
  );
}
