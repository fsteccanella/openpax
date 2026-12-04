import type { OpenAPIHono } from "@hono/zod-openapi";
import { createRoute, z } from "@hono/zod-openapi";
import { service, specialEvent } from "@openpax/db";
import {
  createSpecialEventInputSchema,
  publicSpecialEventResponseSchema,
  specialEventDtoSchema,
  updateSpecialEventInputSchema,
} from "@openpax/shared";
import { and, eq } from "drizzle-orm";
import { requireRestaurant } from "../../auth/middleware.js";
import type { AppContext, AppEnv } from "../../context.js";
import { ApiError } from "../../lib/errors.js";
import {
  jsonBody,
  jsonResponse,
  noContentResponse,
  restaurantIdParam,
  slugParam,
} from "../../lib/openapi.js";
import { findRestaurantBySlug } from "../../lib/restaurant-lookup.js";
import { buildPublicWidgetConfig } from "../widget/index.js";
import * as events from "./service.js";

const idParam = restaurantIdParam.extend({ eventId: z.uuid() });
const eventSlugParam = slugParam.extend({ eventSlug: z.string() });
const base = "/api/v1/restaurants/{restaurantId}/events";

export function specialEventRoutes(app: OpenAPIHono<AppEnv>, ctx: AppContext) {
  app.openapi(
    createRoute({
      method: "get",
      path: base,
      tags: ["Events"],
      middleware: [requireRestaurant(ctx, { service: ["read"] })] as const,
      request: { params: restaurantIdParam },
      responses: { 200: jsonResponse(z.array(specialEventDtoSchema), "Events") },
    }),
    async (c) => c.json(await events.listEvents(ctx, c.get("restaurant")), 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: `${base}/{eventId}`,
      tags: ["Events"],
      middleware: [requireRestaurant(ctx, { service: ["read"] })] as const,
      request: { params: idParam },
      responses: { 200: jsonResponse(specialEventDtoSchema, "Event") },
    }),
    async (c) =>
      c.json(await events.getEvent(ctx, c.get("restaurant"), c.req.valid("param").eventId), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: base,
      tags: ["Events"],
      middleware: [requireRestaurant(ctx, { service: ["create"] })] as const,
      request: { params: restaurantIdParam, body: jsonBody(createSpecialEventInputSchema) },
      responses: { 201: jsonResponse(specialEventDtoSchema, "Created event") },
    }),
    async (c) =>
      c.json(await events.createEvent(ctx, c.get("restaurant"), c.req.valid("json")), 201),
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: `${base}/{eventId}`,
      tags: ["Events"],
      middleware: [requireRestaurant(ctx, { service: ["update"] })] as const,
      request: { params: idParam, body: jsonBody(updateSpecialEventInputSchema) },
      responses: { 200: jsonResponse(specialEventDtoSchema, "Updated event") },
    }),
    async (c) =>
      c.json(
        await events.updateEvent(
          ctx,
          c.get("restaurant"),
          c.req.valid("param").eventId,
          c.req.valid("json"),
        ),
        200,
      ),
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: `${base}/{eventId}`,
      tags: ["Events"],
      middleware: [requireRestaurant(ctx, { service: ["delete"] })] as const,
      request: { params: idParam },
      responses: { 204: noContentResponse },
    }),
    async (c) => {
      await events.deleteEvent(ctx, c.get("restaurant"), c.req.valid("param").eventId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/api/public/v1/restaurants/{slug}/events/{eventSlug}",
      tags: ["Public"],
      request: { params: eventSlugParam },
      responses: { 200: jsonResponse(publicSpecialEventResponseSchema, "Published event landing") },
    }),
    async (c) => {
      const { slug, eventSlug } = c.req.valid("param");
      const r = await findRestaurantBySlug(ctx, slug);
      const [row] = await ctx.db
        .select({ event: specialEvent, dedicated: service })
        .from(specialEvent)
        .innerJoin(service, eq(service.id, specialEvent.serviceId))
        .where(
          and(
            eq(specialEvent.restaurantId, r.id),
            eq(specialEvent.slug, eventSlug),
            eq(specialEvent.published, true),
          ),
        )
        .limit(1);
      if (!row) throw ApiError.notFound("Event");
      const event = events.eventDto(ctx, row.event, row.dedicated, r);
      const config = await buildPublicWidgetConfig(ctx, r);
      const [baseService] = await ctx.db
        .select()
        .from(service)
        .where(eq(service.id, event.baseServiceId))
        .limit(1);
      config.services = [
        {
          id: event.serviceId,
          name: event.name,
          minPartySize: baseService?.minPartySize ?? null,
          maxPartySize: baseService?.maxPartySize ?? null,
        },
      ];
      return c.json(
        {
          event: {
            id: event.id,
            serviceId: event.serviceId,
            name: event.name,
            slug: event.slug,
            description: event.description,
            date: event.date,
            startTime: event.startTime,
            durationMinutes: event.durationMinutes,
            timezone: event.timezone,
            startsAt: event.startsAt,
            endsAt: event.endsAt,
            publicUrl: event.publicUrl,
          },
          config,
        },
        200,
      );
    },
  );
}
