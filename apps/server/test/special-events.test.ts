import { service, specialEvent, waitlistEntry } from "@openpax/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lockRestaurantCalendar } from "../src/lib/locks.js";
import { autoOffer } from "../src/modules/waitlist/service.js";
import {
  api,
  createFixture,
  createTestApp,
  FRIDAY,
  guestBooking,
  romeInstant,
  type TestApp,
} from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

describe("special events", () => {
  const create = async (
    fx: Awaited<ReturnType<typeof createFixture>>,
    slug: string,
    published = true,
  ) =>
    api<{ id: string; serviceId: string; startsAt: string }>(
      t,
      "POST",
      `/api/v1/restaurants/${fx.restaurantId}/events`,
      {
        name: "Serata",
        slug,
        baseServiceId: fx.serviceId,
        date: FRIDAY,
        startTime: "20:00",
        durationMinutes: 120,
        published,
      },
      fx.session,
    );
  it("creates a dedicated service, hides drafts, and publishes one inherited slot", async () => {
    const fx = await createFixture(t);
    const path = `/api/v1/restaurants/${fx.restaurantId}/events`;
    const created = await api<{ id: string; serviceId: string; startsAt: string }>(
      t,
      "POST",
      path,
      {
        name: "Serata",
        slug: "serata",
        baseServiceId: fx.serviceId,
        date: FRIDAY,
        startTime: "20:00",
        durationMinutes: 120,
      },
      fx.session,
    );
    expect(created.status).toBe(201);
    expect(created.body.serviceId).not.toBe(fx.serviceId);
    expect(
      (await api(t, "GET", `/api/public/v1/restaurants/${fx.slug}/events/serata`)).status,
    ).toBe(404);
    const hidden = await api<{ services: { id: string }[] }>(
      t,
      "GET",
      `/api/public/v1/restaurants/${fx.slug}/widget-config`,
    );
    expect(hidden.body.services.map((s) => s.id)).not.toContain(created.body.serviceId);
    const published = await api(
      t,
      "PATCH",
      `${path}/${created.body.id}`,
      { published: true },
      fx.session,
    );
    expect(published.status).toBe(200);
    const landing = await api<{
      event: { serviceId: string };
      config: { services: { id: string }[] };
    }>(t, "GET", `/api/public/v1/restaurants/${fx.slug}/events/serata`);
    expect(landing.status).toBe(200);
    expect(landing.body.config.services.map((s) => s.id)).toEqual([created.body.serviceId]);
    const ordinary = await api<{ slots: { startLocal: string; reason?: string }[] }>(
      t,
      "GET",
      `/api/public/v1/restaurants/${fx.slug}/availability?date=${FRIDAY}&partySize=2`,
    );
    expect(ordinary.body.slots.find((s) => s.startLocal === "19:00")?.reason).toBe(
      "event_conflict",
    );
    const slots = await api<{
      slots: { serviceId: string; startsAt: string; available: boolean }[];
    }>(
      t,
      "GET",
      `/api/public/v1/restaurants/${fx.slug}/availability?date=${FRIDAY}&partySize=2&serviceId=${created.body.serviceId}`,
    );
    expect(slots.status).toBe(200);
    expect(slots.body.slots.filter((s) => s.serviceId === created.body.serviceId)).toEqual([
      expect.objectContaining({
        serviceId: created.body.serviceId,
        startsAt: created.body.startsAt,
        available: true,
      }),
    ]);
    expect(
      (
        await api(
          t,
          "DELETE",
          `/api/v1/restaurants/${fx.restaurantId}/services/${created.body.serviceId}`,
          undefined,
          fx.session,
        )
      ).status,
    ).toBe(409);
  });

  it("rejects publication over existing visits and ordinary bookings across the entire visit", async () => {
    const fx = await createFixture(t);
    const existing = await api(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/bookings`,
      guestBooking(fx, { startsAt: romeInstant(FRIDAY, "19:00") }),
    );
    expect(existing.status).toBe(201);
    const conflict = await create(fx, "conflict-publish");
    expect(conflict.status).toBe(409);
    const event = await create(fx, "future-publish", false);
    expect(event.status).toBe(201);
    expect(
      (
        await api(
          t,
          "PATCH",
          `/api/v1/restaurants/${fx.restaurantId}/events/${event.body.id}`,
          { published: true },
          fx.session,
        )
      ).status,
    ).toBe(409);
  });

  it("keeps event identity in bookings and prevents rescheduling or deleting referenced events", async () => {
    const fx = await createFixture(t);
    const event = await create(fx, "bookable-event");
    expect(event.status).toBe(201);
    const booked = await api<{ serviceDate: string; status: string }>(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/bookings`,
      guestBooking(fx, { serviceId: event.body.serviceId, startsAt: event.body.startsAt }),
    );
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);
    expect(booked.body.serviceDate).toBe(FRIDAY);
    const path = `/api/v1/restaurants/${fx.restaurantId}/events/${event.body.id}`;
    expect((await api(t, "PATCH", path, { startTime: "21:00" }, fx.session)).status).toBe(409);
    expect((await api(t, "PATCH", path, { published: false }, fx.session)).status).toBe(409);
    expect((await api(t, "DELETE", path, undefined, fx.session)).status).toBe(409);
    const renamed = await api(t, "PATCH", path, { name: "New name" }, fx.session);
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
  });

  it("inherits base party limits and keeps event waitlist offers separate", async () => {
    const fx = await createFixture(t);
    const config = await api(
      t,
      "PUT",
      `/api/v1/restaurants/${fx.restaurantId}/services/${fx.serviceId}`,
      {
        name: "Cena",
        weeklyHours: {
          fri: [{ start: "19:00", end: "22:00" }],
        },
        slotIntervalMinutes: 30,
        durationMinutes: 120,
        minPartySize: 3,
        maxPartySize: 6,
      },
      fx.session,
    );
    expect(config.status).toBe(200);
    const event = await create(fx, "limits-event");
    const limited = await api<{ slots: { reason?: string }[] }>(
      t,
      "GET",
      `/api/public/v1/restaurants/${fx.slug}/availability?date=${FRIDAY}&partySize=2&serviceId=${event.body.serviceId}`,
    );
    expect(limited.body.slots[0]?.reason).toBe("party_too_small");
    await api(
      t,
      "PUT",
      `/api/v1/restaurants/${fx.restaurantId}/policy`,
      { waitlistEnabled: true },
      fx.session,
    );
    const joinPath = `/api/public/v1/restaurants/${fx.slug}/waitlist`;
    const guest = { name: "Guest", email: "guest-events@example.com", phone: "+39 340 1112223" };
    const ordinary = await api<{ id: string }>(t, "POST", joinPath, {
      serviceDate: FRIDAY,
      partySize: 4,
      guest,
    });
    expect(ordinary.status).toBe(201);
    const joined = await api<{ id: string; preferredTime: string }>(t, "POST", joinPath, {
      serviceId: event.body.serviceId,
      serviceDate: FRIDAY,
      partySize: 4,
      guest,
    });
    expect(joined.status).toBe(201);
    const staffPath = `/api/v1/restaurants/${fx.restaurantId}/waitlist`;
    const eventOffer = { serviceId: event.body.serviceId, startsAt: event.body.startsAt };
    expect(
      (await api(t, "POST", `${staffPath}/${ordinary.body.id}/offer`, eventOffer, fx.session))
        .status,
    ).toBe(409);
    expect(
      (
        await api(
          t,
          "POST",
          `${staffPath}/${joined.body.id}/offer`,
          { serviceId: fx.serviceId, startsAt: romeInstant(FRIDAY, "19:00") },
          fx.session,
        )
      ).status,
    ).toBe(409);
  });

  it("inherits live base capacity rules and closures without exposing extra event times", async () => {
    const fx = await createFixture(t);
    const event = await create(fx, "inherited-capacity");
    const base = `/api/v1/restaurants/${fx.restaurantId}`;
    const url = `/api/public/v1/restaurants/${fx.slug}/availability?date=${FRIDAY}&partySize=2&serviceId=${event.body.serviceId}`;
    const slot = async () => {
      const result = await api<{ slots: { startLocal: string; reason?: string }[] }>(t, "GET", url);
      return result.body.slots;
    };
    expect(await slot()).toHaveLength(1);
    const rule = await api<{ id: string }>(
      t,
      "POST",
      `${base}/capacity-rules`,
      {
        serviceId: fx.serviceId,
        date: FRIDAY,
        startTime: "20:00",
        endTime: "20:30",
        maxCovers: 0,
      },
      fx.session,
    );
    expect(rule.status, JSON.stringify(rule.body)).toBe(201);
    expect((await slot())[0]?.reason).toBe("full");
    expect(
      (await api(t, "DELETE", `${base}/capacity-rules/${rule.body.id}`, undefined, fx.session))
        .status,
    ).toBe(204);
    expect((await slot())[0]?.reason).toBeUndefined();
    const closed = await api<{ id: string }>(
      t,
      "POST",
      `${base}/schedule-exceptions`,
      {
        serviceId: fx.serviceId,
        date: FRIDAY,
        closed: true,
      },
      fx.session,
    );
    expect(closed.status).toBe(201);
    expect(await slot()).toEqual([]);
    const reopened = await api(
      t,
      "PUT",
      `${base}/schedule-exceptions/${closed.body.id}`,
      {
        serviceId: fx.serviceId,
        date: FRIDAY,
        closed: false,
        windows: [{ start: "19:00", end: "21:00" }],
      },
      fx.session,
    );
    expect(reopened.status).toBe(200);
    expect((await slot()).map((s) => s.startLocal)).toEqual(["20:00"]);
  });

  it("reuses deposit checkout and table assignment for event bookings", async () => {
    const fx = await createFixture(t);
    const base = `/api/v1/restaurants/${fx.restaurantId}`;
    const payment = await api(
      t,
      "PUT",
      `${base}/payments/config`,
      {
        secretKey: "sk_test_abcdef1234",
        webhookSecret: "whsec_test",
        mode: "deposit",
        amountCents: 1000,
        minPartySize: null,
        paymentWindowMinutes: 30,
        refundOnCancel: true,
        chargeNoShow: true,
      },
      fx.session,
    );
    expect(payment.status).toBe(200);
    const area = await api<{ id: string }>(
      t,
      "POST",
      `${base}/areas`,
      { name: "Sala" },
      fx.session,
    );
    expect(area.status).toBe(201);
    const table = await api(
      t,
      "POST",
      `${base}/tables`,
      {
        name: "T1",
        areaId: area.body.id,
        maxCovers: 4,
        x: 10,
        y: 10,
      },
      fx.session,
    );
    expect(table.status).toBe(201);
    const event = await create(fx, "paid-event");
    const booked = await api<{
      id: string;
      status: string;
      payment: { amountCents: number; checkoutUrl: string };
    }>(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/bookings`,
      guestBooking(fx, {
        serviceId: event.body.serviceId,
        startsAt: event.body.startsAt,
        partySize: 2,
      }),
    );
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);
    expect(booked.body.status).toBe("pending");
    expect(booked.body.payment.amountCents).toBe(2000);
    expect(booked.body.payment.checkoutUrl).toBeTruthy();
    const staff = await api<{ tables: { name: string }[] }>(
      t,
      "GET",
      `${base}/bookings/${booked.body.id}`,
      undefined,
      fx.session,
    );
    expect(staff.body.tables.map((x) => x.name)).toEqual(["T1"]);
  });

  it("guards timezone and historical references and rejects conflicting CSV imports", async () => {
    const fx = await createFixture(t);
    const base = `/api/v1/restaurants/${fx.restaurantId}`;
    const event = await create(fx, "csv-event");
    expect(event.status).toBe(201);
    const timezone = await api(t, "PATCH", base, { timezone: "Europe/London" }, fx.session);
    expect(timezone.status).toBe(409);
    const csv = [
      "date,time,guests,name,email,service,status",
      `${FRIDAY},20:00,2,Import Guest,import-event@example.com,Cena,confirmed`,
      `${FRIDAY},21:00,2,Import Event,import-wrong@example.com,Serata,confirmed`,
    ].join("\n");
    const response = await t.app.request(`${base}/bookings/import`, {
      method: "POST",
      headers: {
        cookie: fx.session.cookie,
        origin: "http://localhost:3000",
        "content-type": "text/csv",
      },
      body: csv,
    });
    expect(response.status).toBe(200);
    const report = (await response.json()) as { created: number; skipped: number };
    expect(report.created).toBe(0);
    expect(report.skipped).toBe(2);
  });

  it("keeps historical booking and waitlist-offer references immutable", async () => {
    const fx = await createFixture(t);
    const base = `/api/v1/restaurants/${fx.restaurantId}`;
    const event = await create(fx, "immutable-event");
    const booked = await api<{ id: string }>(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/bookings`,
      guestBooking(fx, { serviceId: event.body.serviceId, startsAt: event.body.startsAt }),
    );
    expect(booked.status).toBe(201);
    const cancelled = await api(
      t,
      "POST",
      `${base}/bookings/${booked.body.id}/actions`,
      {
        action: "cancel",
      },
      fx.session,
    );
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(
      (
        await api(
          t,
          "PATCH",
          `${base}/events/${event.body.id}`,
          {
            durationMinutes: 150,
          },
          fx.session,
        )
      ).status,
    ).toBe(409);
    await api(t, "PUT", `${base}/policy`, { waitlistEnabled: true }, fx.session);
    const join = await api<{ id: string }>(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/waitlist`,
      {
        serviceDate: FRIDAY,
        partySize: 2,
        serviceId: event.body.serviceId,
        guest: { name: "Waiter", email: "historical-event@example.com", phone: "+39 340 1112223" },
      },
    );
    expect(join.status, JSON.stringify(join.body)).toBe(201);
    const offer = await api(
      t,
      "POST",
      `${base}/waitlist/${join.body.id}/offer`,
      {
        serviceId: event.body.serviceId,
        startsAt: event.body.startsAt,
      },
      fx.session,
    );
    expect(offer.status, JSON.stringify(offer.body)).toBe(200);
    expect(
      (
        await api(
          t,
          "PATCH",
          `${base}/events/${event.body.id}`,
          {
            baseServiceId: fx.serviceId,
            published: false,
          },
          fx.session,
        )
      ).status,
    ).toBe(409);
  });

  it("protects a historical offeredServiceId even when serviceId is null", async () => {
    const fx = await createFixture(t);
    const event = await create(fx, "legacy-offer");
    const enabled = await api(
      t,
      "PUT",
      `/api/v1/restaurants/${fx.restaurantId}/policy`,
      { waitlistEnabled: true },
      fx.session,
    );
    expect(enabled.status).toBe(200);
    const entry = await api<{ id: string }>(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/waitlist`,
      {
        serviceDate: FRIDAY,
        partySize: 2,
        guest: { name: "Legacy", email: "legacy-offer@example.com", phone: "+39 340 1112223" },
      },
    );
    expect(entry.status).toBe(201);
    // Historical data may predate the event/ordinary offer separation.
    await t.ctx.db
      .update(waitlistEntry)
      .set({ offeredServiceId: event.body.serviceId })
      .where(eq(waitlistEntry.id, entry.body.id));
    const path = `/api/v1/restaurants/${fx.restaurantId}/events/${event.body.id}`;
    expect((await api(t, "PATCH", path, { published: false }, fx.session)).status).toBe(409);
    expect((await api(t, "DELETE", path, undefined, fx.session)).status).toBe(409);
  });

  it("waits for the restaurant calendar guard before publishing", async () => {
    const fx = await createFixture(t);
    const path = `/api/v1/restaurants/${fx.restaurantId}/events`;
    const event = await create(fx, "guard-publish", false);
    expect(event.status).toBe(201);
    let release!: () => void;
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const holder = t.ctx.db.transaction(async (tx) => {
      await lockRestaurantCalendar(tx, fx.restaurantId);
      acquired();
      await held;
    });
    await ready;
    const publish = api(t, "PATCH", `${path}/${event.body.id}`, { published: true }, fx.session);
    try {
      const outcome = await Promise.race([
        publish.then(() => "settled"),
        new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 80)),
      ]);
      expect(outcome).toBe("waiting");
    } finally {
      release();
      await holder;
    }
    expect((await publish).status).toBe(200);
  });

  it("uses the online notice policy for ordinary auto-offers", async () => {
    const fx = await createFixture(t);
    const base = `/api/v1/restaurants/${fx.restaurantId}`;
    expect(
      (
        await api(
          t,
          "PUT",
          `${base}/policy`,
          {
            waitlistEnabled: true,
            waitlistAutoOffer: true,
            minLeadMinutes: 4000,
          },
          fx.session,
        )
      ).status,
    ).toBe(200);
    const joined = await api(t, "POST", `/api/public/v1/restaurants/${fx.slug}/waitlist`, {
      serviceDate: FRIDAY,
      partySize: 2,
      preferredTime: "20:00",
      guest: { name: "Ordinary", email: "ordinary-notice@example.com" },
    });
    expect(joined.status).toBe(201);
    const staff = await api<{ slots: { startLocal: string; available: boolean }[] }>(
      t,
      "GET",
      `${base}/availability?date=${FRIDAY}&partySize=2`,
      undefined,
      fx.session,
    );
    expect(staff.body.slots.find((s) => s.startLocal === "20:00")?.available).toBe(true);
    const r = await t.ctx.db.query.restaurant.findFirst({
      where: (row, { eq: equals }) => equals(row.id, fx.restaurantId),
    });
    if (!r) throw new Error("Restaurant fixture missing");
    expect(await autoOffer(t.ctx, r, FRIDAY)).toBeNull();
  });

  it("auto-offers the event only and accepts with existing forceConfirmed semantics", async () => {
    const fx = await createFixture(t, { maxCoversPerSlot: 2 });
    const base = `/api/v1/restaurants/${fx.restaurantId}`;
    const event = await create(fx, "auto-event");
    const initial = await api<{ id: string }>(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/bookings`,
      guestBooking(fx, { serviceId: event.body.serviceId, startsAt: event.body.startsAt }),
    );
    expect(initial.status).toBe(201);
    expect(
      (
        await api(
          t,
          "PUT",
          `${base}/policy`,
          { waitlistEnabled: true, waitlistAutoOffer: true },
          fx.session,
        )
      ).status,
    ).toBe(200);
    const joined = await api<{ id: string; manageUrl: string }>(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/waitlist`,
      {
        serviceDate: FRIDAY,
        serviceId: event.body.serviceId,
        partySize: 2,
        guest: { name: "Event guest", email: "event-auto@example.com" },
      },
    );
    expect(joined.status).toBe(201);
    expect(
      (
        await api(
          t,
          "PUT",
          `${base}/payments/config`,
          {
            secretKey: "sk_test_abcdef1234",
            webhookSecret: "whsec_test",
            mode: "deposit",
            amountCents: 1000,
            minPartySize: null,
            paymentWindowMinutes: 30,
            refundOnCancel: true,
            chargeNoShow: true,
          },
          fx.session,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await api(
          t,
          "POST",
          `${base}/bookings/${initial.body.id}/actions`,
          { action: "cancel" },
          fx.session,
        )
      ).status,
    ).toBe(200);
    await t.processEvents();
    const token = joined.body.manageUrl.split("/").pop();
    const offered = await api<{ status: string; offer: { startsAt: string } }>(
      t,
      "GET",
      `/api/public/v1/waitlist/${token}`,
    );
    expect(offered.body.status).toBe("offered");
    expect(offered.body.offer.startsAt).toBe(event.body.startsAt);
    const accepted = await api<{ status: string; payment: unknown }>(
      t,
      "POST",
      `/api/public/v1/waitlist/${token}/accept`,
    );
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(201);
    expect(accepted.body).toMatchObject({ status: "confirmed", payment: null });
  });

  it("rejects a join after event deletion wins the calendar guard", async () => {
    const fx = await createFixture(t);
    const event = await create(fx, "deleted-during-join");
    expect(
      (
        await api(
          t,
          "PUT",
          `/api/v1/restaurants/${fx.restaurantId}/policy`,
          { waitlistEnabled: true },
          fx.session,
        )
      ).status,
    ).toBe(200);
    let release!: () => void;
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const deleting = t.ctx.db.transaction(async (tx) => {
      await lockRestaurantCalendar(tx, fx.restaurantId);
      await tx.delete(specialEvent).where(eq(specialEvent.id, event.body.id));
      await tx.delete(service).where(eq(service.id, event.body.serviceId));
      acquired();
      await held;
    });
    await ready;
    const joining = api<{ code: string }>(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/waitlist`,
      {
        serviceDate: FRIDAY,
        serviceId: event.body.serviceId,
        partySize: 2,
        guest: { name: "Late", email: "late-join@example.com" },
      },
    );
    release();
    await deleting;
    const result = await joining;
    expect([404, 409]).toContain(result.status);
    expect(result.status).not.toBe(500);
  });

  it("rejects an offer after event deletion wins the calendar guard", async () => {
    const fx = await createFixture(t);
    const event = await create(fx, "deleted-during-offer");
    const base = `/api/v1/restaurants/${fx.restaurantId}`;
    expect(
      (await api(t, "PUT", `${base}/policy`, { waitlistEnabled: true }, fx.session)).status,
    ).toBe(200);
    const entry = await api<{ id: string }>(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/waitlist`,
      {
        serviceDate: FRIDAY,
        partySize: 2,
        guest: { name: "Ordinary", email: "ordinary-offer@example.com", phone: "+39 340 3334445" },
      },
    );
    expect(entry.status).toBe(201);
    let release!: () => void;
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const deleting = t.ctx.db.transaction(async (tx) => {
      await lockRestaurantCalendar(tx, fx.restaurantId);
      await tx.delete(specialEvent).where(eq(specialEvent.id, event.body.id));
      await tx.delete(service).where(eq(service.id, event.body.serviceId));
      acquired();
      await held;
    });
    await ready;
    const offering = api(
      t,
      "POST",
      `${base}/waitlist/${entry.body.id}/offer`,
      { serviceId: event.body.serviceId, startsAt: event.body.startsAt },
      fx.session,
    );
    release();
    await deleting;
    const result = await offering;
    expect([404, 409]).toContain(result.status);
  });

  it("counts event bookings against a positive inherited service-scoped rule", async () => {
    const fx = await createFixture(t);
    const base = `/api/v1/restaurants/${fx.restaurantId}`;
    const rule = await api(
      t,
      "POST",
      `${base}/capacity-rules`,
      {
        serviceId: fx.serviceId,
        date: FRIDAY,
        startTime: "20:00",
        endTime: "20:30",
        maxCovers: 2,
      },
      fx.session,
    );
    expect(rule.status).toBe(201);
    const event = await create(fx, "covers-event");
    const first = await api(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/bookings`,
      guestBooking(fx, { serviceId: event.body.serviceId, startsAt: event.body.startsAt }),
    );
    expect(first.status).toBe(201);
    const remaining = await api<{ slots: { available: boolean; reason?: string }[] }>(
      t,
      "GET",
      `/api/public/v1/restaurants/${fx.slug}/availability?date=${FRIDAY}&partySize=2&serviceId=${event.body.serviceId}`,
    );
    expect(remaining.body.slots[0]).toMatchObject({ available: false, reason: "full" });
    const second = await api(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/bookings`,
      guestBooking(fx, {
        serviceId: event.body.serviceId,
        startsAt: event.body.startsAt,
        guest: { name: "Second", email: "second-covers@example.com", phone: "+39 340 3334445" },
      }),
    );
    expect(second.status, JSON.stringify(second.body)).toBe(409);
  });

  it("blocks next-day ordinary visits and preserves January civil arrival date", async () => {
    const fx = await createFixture(t);
    const base = `/api/v1/restaurants/${fx.restaurantId}`;
    expect(
      (await api(t, "PUT", `${base}/policy`, { maxAdvanceDays: 300 }, fx.session)).status,
    ).toBe(200);
    const event = await api<{ startsAt: string; endsAt: string; serviceId: string }>(
      t,
      "POST",
      `${base}/events`,
      {
        name: "New Year",
        slug: "overnight-owner",
        baseServiceId: fx.serviceId,
        date: "2026-12-31",
        startTime: "23:00",
        durationMinutes: 180,
        published: true,
      },
      fx.session,
    );
    expect(event.status).toBe(201);
    const ordinary = await api<{ id: string }>(
      t,
      "POST",
      `${base}/services`,
      {
        name: "Early",
        weeklyHours: { fri: [{ start: "00:30", end: "03:00" }] },
        slotIntervalMinutes: 30,
        durationMinutes: 60,
      },
      fx.session,
    );
    expect(ordinary.status).toBe(201);
    const nextDay = await api<{
      slots: { serviceId: string; startLocal: string; reason?: string }[];
    }>(
      t,
      "GET",
      `/api/public/v1/restaurants/${fx.slug}/availability?date=2027-01-01&partySize=2&serviceId=${ordinary.body.id}`,
    );
    expect(nextDay.body.slots.find((slot) => slot.startLocal === "00:30")?.reason).toBe(
      "event_conflict",
    );

    const another = await api<{ startsAt: string; serviceId: string }>(
      t,
      "POST",
      `${base}/events`,
      {
        name: "Late brunch",
        slug: "jan-first-arrival",
        baseServiceId: fx.serviceId,
        date: "2027-01-01",
        startTime: "03:00",
        durationMinutes: 90,
        published: true,
      },
      fx.session,
    );
    expect(another.status).toBe(201);
    const booked = await api<{ serviceDate: string }>(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/bookings`,
      guestBooking(fx, { serviceId: another.body.serviceId, startsAt: another.body.startsAt }),
    );
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);
    expect(booked.body.serviceDate).toBe("2027-01-01");
  });

  it("returns absolute public links on staff and public DTOs", async () => {
    const fx = await createFixture(t);
    const event = await create(fx, "share-url");
    const expected = `${t.ctx.env.PUBLIC_URL}/book/${fx.slug}/events/share-url`;
    const staff = await api<{ publicUrl: string }>(
      t,
      "GET",
      `/api/v1/restaurants/${fx.restaurantId}/events/${event.body.id}`,
      undefined,
      fx.session,
    );
    const publicResponse = await api<{ event: { publicUrl: string } }>(
      t,
      "GET",
      `/api/public/v1/restaurants/${fx.slug}/events/share-url`,
    );
    expect(staff.body.publicUrl).toBe(expected);
    expect(publicResponse.body.event.publicUrl).toBe(expected);
  });
});
