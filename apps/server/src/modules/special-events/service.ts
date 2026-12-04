import { ACTIVE_BOOKING_STATUSES, localToInstant, parseLocalTime } from "@openpax/core";
import {
  booking,
  type DbOrTx,
  restaurant,
  service,
  specialEvent,
  waitlistEntry,
} from "@openpax/db";
import type {
  CreateSpecialEventInput,
  SpecialEventDto,
  UpdateSpecialEventInput,
} from "@openpax/shared";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { AppContext, RestaurantRow } from "../../context.js";
import { ApiError } from "../../lib/errors.js";
import { lockRestaurantCalendar, uniqueViolation } from "../../lib/locks.js";

type EventRow = typeof specialEvent.$inferSelect;
type ServiceRow = typeof service.$inferSelect;

export function eventInstants(
  event: Pick<EventRow, "date" | "startTime">,
  durationMinutes: number,
  timezone: string,
) {
  const minute = parseLocalTime(event.startTime);
  return {
    startsAt: localToInstant(event.date, minute, timezone),
    endsAt: localToInstant(event.date, minute + durationMinutes, timezone),
  };
}

export function eventDto(
  ctx: AppContext,
  event: EventRow,
  dedicated: ServiceRow,
  r: RestaurantRow,
): SpecialEventDto {
  const { startsAt, endsAt } = eventInstants(event, dedicated.durationMinutes, r.timezone);
  return {
    id: event.id,
    restaurantId: event.restaurantId,
    serviceId: event.serviceId,
    baseServiceId: event.baseServiceId,
    name: dedicated.name,
    slug: event.slug,
    description: event.description,
    date: event.date,
    startTime: event.startTime,
    durationMinutes: dedicated.durationMinutes,
    published: event.published,
    timezone: r.timezone,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
    publicUrl: `${ctx.env.PUBLIC_URL.replace(/\/$/, "")}/book/${r.slug}/events/${event.slug}`,
    createdAt: event.createdAt.toISOString(),
    updatedAt: event.updatedAt.toISOString(),
  };
}

export async function eventForService(db: DbOrTx, restaurantId: string, serviceId: string) {
  const [event] = await db
    .select()
    .from(specialEvent)
    .where(and(eq(specialEvent.restaurantId, restaurantId), eq(specialEvent.serviceId, serviceId)))
    .limit(1);
  return event;
}

export async function assertEventBookingInterval(
  db: DbOrTx,
  r: RestaurantRow,
  serviceId: string,
  startsAt: Date,
  endsAt: Date,
  serviceDate: string,
) {
  const rows = await db
    .select({ event: specialEvent, dedicated: service })
    .from(specialEvent)
    .innerJoin(service, eq(service.id, specialEvent.serviceId))
    .where(and(eq(specialEvent.restaurantId, r.id), eq(specialEvent.published, true)));
  const event = rows.find((row) => row.event.serviceId === serviceId);
  if (event) {
    const interval = eventInstants(event.event, event.dedicated.durationMinutes, r.timezone);
    if (
      event.event.date !== serviceDate ||
      startsAt.getTime() !== interval.startsAt.getTime() ||
      endsAt.getTime() !== interval.endsAt.getTime()
    )
      throw ApiError.conflict(
        "event_conflict",
        "Event booking must use its published arrival and interval",
      );
    const [base] = await db
      .select({ active: service.active })
      .from(service)
      .where(eq(service.id, event.event.baseServiceId))
      .limit(1);
    if (!base?.active) throw ApiError.conflict("event_conflict", "Base service is inactive");
  } else if (await eventForService(db, r.id, serviceId)) {
    throw ApiError.conflict("event_conflict", "Event is not published");
  } else if (
    rows.some(({ event, dedicated }) => {
      const interval = eventInstants(event, dedicated.durationMinutes, r.timezone);
      return startsAt < interval.endsAt && endsAt > interval.startsAt;
    })
  )
    throw ApiError.conflict("event_conflict", "Ordinary visit overlaps a published event");
}

export async function assertOrdinaryService(db: DbOrTx, restaurantId: string, serviceId: string) {
  const [base] = await db
    .select()
    .from(service)
    .where(and(eq(service.id, serviceId), eq(service.restaurantId, restaurantId)))
    .limit(1);
  if (!base || (await eventForService(db, restaurantId, serviceId)))
    throw ApiError.badRequest(
      "invalid_base_service",
      "Base service must be an ordinary service in this restaurant",
    );
  return base;
}

async function assertUnreferenced(db: DbOrTx, event: EventRow) {
  const [usedBooking] = await db
    .select({ id: booking.id })
    .from(booking)
    .where(eq(booking.serviceId, event.serviceId))
    .limit(1);
  const [usedWaitlist] = await db
    .select({ id: waitlistEntry.id })
    .from(waitlistEntry)
    .where(
      or(
        eq(waitlistEntry.serviceId, event.serviceId),
        eq(waitlistEntry.offeredServiceId, event.serviceId),
      ),
    )
    .limit(1);
  if (usedBooking || usedWaitlist)
    throw ApiError.conflict("event_in_use", "Event has booking or waitlist history");
}

async function assertPublishable(
  db: DbOrTx,
  event: EventRow,
  durationMinutes: number,
  r: RestaurantRow,
) {
  const { startsAt, endsAt } = eventInstants(event, durationMinutes, r.timezone);
  const others = await db
    .select({ event: specialEvent, dedicated: service })
    .from(specialEvent)
    .innerJoin(service, eq(service.id, specialEvent.serviceId))
    .where(
      and(
        eq(specialEvent.restaurantId, r.id),
        eq(specialEvent.published, true),
        sql`${specialEvent.id} <> ${event.id}`,
      ),
    );
  const other = others.some(({ event: candidate, dedicated }) => {
    const interval = eventInstants(candidate, dedicated.durationMinutes, r.timezone);
    return interval.startsAt < endsAt && interval.endsAt > startsAt;
  });
  const [ordinary] = await db
    .select({ id: booking.id })
    .from(booking)
    .where(
      and(
        eq(booking.restaurantId, r.id),
        inArray(booking.status, [...ACTIVE_BOOKING_STATUSES]),
        sql`${booking.startsAt} < ${endsAt}`,
        sql`${booking.endsAt} > ${startsAt}`,
        sql`not exists (select 1 from special_event e where e.service_id = ${booking.serviceId})`,
      ),
    )
    .limit(1);
  if (other || ordinary)
    throw ApiError.conflict(
      "event_conflict",
      "Event interval overlaps an existing event or booking",
    );
}

export async function listEvents(ctx: AppContext, r: RestaurantRow) {
  const rows = await ctx.db
    .select({ event: specialEvent, dedicated: service })
    .from(specialEvent)
    .innerJoin(service, eq(service.id, specialEvent.serviceId))
    .where(eq(specialEvent.restaurantId, r.id));
  return rows.map(({ event, dedicated }) => eventDto(ctx, event, dedicated, r));
}

export async function getEvent(ctx: AppContext, r: RestaurantRow, eventId: string) {
  const [row] = await ctx.db
    .select({ event: specialEvent, dedicated: service })
    .from(specialEvent)
    .innerJoin(service, eq(service.id, specialEvent.serviceId))
    .where(and(eq(specialEvent.restaurantId, r.id), eq(specialEvent.id, eventId)))
    .limit(1);
  if (!row) throw ApiError.notFound("Event");
  return eventDto(ctx, row.event, row.dedicated, r);
}

export async function createEvent(
  ctx: AppContext,
  r: RestaurantRow,
  input: CreateSpecialEventInput,
) {
  try {
    return await ctx.db.transaction(async (tx) => {
      await lockRestaurantCalendar(tx, r.id);
      const [current] = await tx.select().from(restaurant).where(eq(restaurant.id, r.id)).limit(1);
      if (!current) throw ApiError.notFound("Restaurant");
      const base = await assertOrdinaryService(tx, r.id, input.baseServiceId);
      const [dedicated] = await tx
        .insert(service)
        .values({
          restaurantId: r.id,
          name: input.name,
          durationMinutes: input.durationMinutes,
          slotIntervalMinutes: base.slotIntervalMinutes,
          weeklyHours: {},
        })
        .returning();
      if (!dedicated) throw new Error("event service insert failed");
      const [event] = await tx
        .insert(specialEvent)
        .values({
          restaurantId: r.id,
          serviceId: dedicated.id,
          baseServiceId: base.id,
          slug: input.slug,
          description: input.description ?? null,
          date: input.date,
          startTime: input.startTime,
          published: input.published,
        })
        .returning();
      if (!event) throw new Error("event insert failed");
      if (event.published) await assertPublishable(tx, event, dedicated.durationMinutes, current);
      return eventDto(ctx, event, dedicated, current);
    });
  } catch (error) {
    if (uniqueViolation(error) === "special_event_restaurant_slug_idx")
      throw ApiError.conflict("slug_taken", "Event slug already in use");
    throw error;
  }
}

export async function updateEvent(
  ctx: AppContext,
  r: RestaurantRow,
  eventId: string,
  input: UpdateSpecialEventInput,
) {
  return ctx.db.transaction(async (tx) => {
    await lockRestaurantCalendar(tx, r.id);
    const [current] = await tx.select().from(restaurant).where(eq(restaurant.id, r.id)).limit(1);
    if (!current) throw ApiError.notFound("Restaurant");
    const [row] = await tx
      .select({ event: specialEvent, dedicated: service })
      .from(specialEvent)
      .innerJoin(service, eq(service.id, specialEvent.serviceId))
      .where(and(eq(specialEvent.restaurantId, r.id), eq(specialEvent.id, eventId)))
      .limit(1);
    if (!row) throw ApiError.notFound("Event");
    const { event, dedicated } = row;
    if (input.baseServiceId !== undefined)
      await assertOrdinaryService(tx, r.id, input.baseServiceId);
    if (
      (input.baseServiceId !== undefined && input.baseServiceId !== event.baseServiceId) ||
      (input.date !== undefined && input.date !== event.date) ||
      (input.startTime !== undefined && input.startTime !== event.startTime) ||
      (input.durationMinutes !== undefined &&
        input.durationMinutes !== dedicated.durationMinutes) ||
      (input.published === false && event.published)
    )
      await assertUnreferenced(tx, event);
    const [nextService] = await tx
      .update(service)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.durationMinutes !== undefined ? { durationMinutes: input.durationMinutes } : {}),
        updatedAt: new Date(),
      })
      .where(eq(service.id, dedicated.id))
      .returning();
    const [nextEvent] = await tx
      .update(specialEvent)
      .set({
        ...(input.baseServiceId !== undefined ? { baseServiceId: input.baseServiceId } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.date !== undefined ? { date: input.date } : {}),
        ...(input.startTime !== undefined ? { startTime: input.startTime } : {}),
        ...(input.published !== undefined ? { published: input.published } : {}),
        updatedAt: new Date(),
      })
      .where(eq(specialEvent.id, event.id))
      .returning();
    if (!nextEvent || !nextService) throw new Error("event update failed");
    if (nextEvent.published)
      await assertPublishable(tx, nextEvent, nextService.durationMinutes, current);
    return eventDto(ctx, nextEvent, nextService, current);
  });
}

export async function deleteEvent(ctx: AppContext, r: RestaurantRow, eventId: string) {
  await ctx.db.transaction(async (tx) => {
    await lockRestaurantCalendar(tx, r.id);
    const [event] = await tx
      .select()
      .from(specialEvent)
      .where(and(eq(specialEvent.restaurantId, r.id), eq(specialEvent.id, eventId)))
      .limit(1);
    if (!event) throw ApiError.notFound("Event");
    await assertUnreferenced(tx, event);
    await tx.delete(specialEvent).where(eq(specialEvent.id, event.id));
    await tx.delete(service).where(eq(service.id, event.serviceId));
  });
}
