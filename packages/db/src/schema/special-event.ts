import { sql } from "drizzle-orm";
import { boolean, check, date, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./columns.js";
import { restaurant } from "./restaurant.js";
import { service } from "./service.js";

export const specialEvent = pgTable(
  "special_event",
  {
    id: id(),
    restaurantId: uuid()
      .notNull()
      .references(() => restaurant.id, { onDelete: "cascade" }),
    serviceId: uuid()
      .notNull()
      .references(() => service.id, { onDelete: "restrict" }),
    baseServiceId: uuid()
      .notNull()
      .references(() => service.id, { onDelete: "restrict" }),
    slug: text().notNull(),
    description: text(),
    date: date().notNull(),
    startTime: text().notNull(),
    published: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("special_event_service_idx").on(t.serviceId),
    uniqueIndex("special_event_restaurant_slug_idx").on(t.restaurantId, t.slug),
    index("special_event_restaurant_date_idx").on(t.restaurantId, t.date),
    check("special_event_distinct_services", sql`${t.serviceId} <> ${t.baseServiceId}`),
  ],
);
