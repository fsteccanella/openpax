import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  api,
  createFixture,
  createTestApp,
  type Fixture,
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

type Event = {
  id: string;
  serviceId: string;
  startsAt: string;
  endsAt: string;
  published: boolean;
};
const path = (fx: Fixture) => `/api/v1/restaurants/${fx.restaurantId}/events`;
const publicPath = (fx: Fixture, slug: string) =>
  `/api/public/v1/restaurants/${fx.slug}/events/${slug}`;
const bookingPath = (fx: Fixture) => `/api/public/v1/restaurants/${fx.slug}/bookings`;

async function event(fx: Fixture, slug: string, extra: Record<string, unknown> = {}) {
  return api<Event>(
    t,
    "POST",
    path(fx),
    {
      name: `Event ${slug}`,
      slug,
      baseServiceId: fx.serviceId,
      date: FRIDAY,
      startTime: "20:00",
      durationMinutes: 120,
      ...extra,
    },
    fx.session,
  );
}

describe("special events: independent adversarial boundaries", () => {
  it("isolates drafts and tenants without leaking their dedicated service into ordinary availability", async () => {
    const owner = await createFixture(t);
    const other = await createFixture(t);
    const draft = await event(owner, "private-evening");
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    expect((await api(t, "GET", publicPath(owner, "private-evening"))).status).toBe(404);
    expect(
      (await api(t, "GET", `${path(other)}/${draft.body.id}`, undefined, other.session)).status,
    ).toBe(404);
    const ordinary = await api<{
      services: Array<{ id: string }>;
      slots: Array<{ serviceId: string }>;
    }>(
      t,
      "GET",
      `/api/public/v1/restaurants/${owner.slug}/availability?date=${FRIDAY}&partySize=2`,
    );
    expect(ordinary.status).toBe(200);
    expect(ordinary.body.services?.some((s) => s.id === draft.body.serviceId)).toBe(false);
    expect(ordinary.body.slots.some((s) => s.serviceId === draft.body.serviceId)).toBe(false);
    const foreign = await event(other, "foreign-base", { baseServiceId: owner.serviceId });
    expect(foreign.status).not.toBe(201);
  });

  it("serializes publication against simultaneous ordinary booking writes: never both succeed", async () => {
    const fx = await createFixture(t);
    const draft = await event(fx, "publication-race");
    expect(draft.status).toBe(201);
    // Both requests start without awaiting the other; each uses an independent DB connection.
    const [publish, book] = await Promise.all([
      api<Event>(t, "PATCH", `${path(fx)}/${draft.body.id}`, { published: true }, fx.session),
      api(t, "POST", bookingPath(fx), guestBooking(fx, { startsAt: romeInstant(FRIDAY, "20:30") })),
    ]);
    expect([publish.status === 200, book.status === 201].filter(Boolean)).toHaveLength(1);
    expect([publish.status, book.status].some((s) => s === 409)).toBe(true);
  });

  it("serializes two simultaneous publications of intersecting events", async () => {
    const fx = await createFixture(t);
    const a = await event(fx, "race-a");
    const b = await event(fx, "race-b", { startTime: "20:30" });
    expect([a.status, b.status]).toEqual([201, 201]);
    const [first, second] = await Promise.all([
      api(t, "PATCH", `${path(fx)}/${a.body.id}`, { published: true }, fx.session),
      api(t, "PATCH", `${path(fx)}/${b.body.id}`, { published: true }, fx.session),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
  });

  it("serializes publication against an ordinary booking update", async () => {
    const fx = await createFixture(t);
    const existing = await api<{ id: string }>(
      t,
      "POST",
      bookingPath(fx),
      guestBooking(fx, {
        startsAt: romeInstant(FRIDAY, "19:00"),
      }),
    );
    expect(existing.status).toBe(201);
    const draft = await event(fx, "update-race", { startTime: "21:30" });
    expect(draft.status).toBe(201);
    const [publish, update] = await Promise.all([
      api(t, "PATCH", `${path(fx)}/${draft.body.id}`, { published: true }, fx.session),
      api(
        t,
        "PATCH",
        `/api/v1/restaurants/${fx.restaurantId}/bookings/${existing.body.id}`,
        { startsAt: romeInstant(FRIDAY, "20:00") },
        fx.session,
      ),
    ]);
    expect([publish.status === 200, update.status === 200].filter(Boolean)).toHaveLength(1);
    expect([publish.status, update.status]).toContain(409);
  });

  it("rejects staff override on create/update and reopening a completed overlapping visit", async () => {
    const fx = await createFixture(t);
    const bookingRoot = `/api/v1/restaurants/${fx.restaurantId}/bookings`;
    const old = await api<{ id: string }>(
      t,
      "POST",
      bookingRoot,
      {
        serviceId: fx.serviceId,
        startsAt: romeInstant(FRIDAY, "19:00"),
        partySize: 2,
        customer: { name: "Old Visit" },
        source: "walk_in",
      },
      fx.session,
    );
    expect(old.status).toBe(201);
    for (const action of ["seat", "complete"]) {
      expect(
        (await api(t, "POST", `${bookingRoot}/${old.body.id}/actions`, { action }, fx.session))
          .status,
      ).toBe(200);
    }
    const published = await event(fx, "override-guard", { startTime: "20:00", published: true });
    expect(published.status, JSON.stringify(published.body)).toBe(201);
    const forced = await api(
      t,
      "POST",
      bookingRoot,
      {
        serviceId: fx.serviceId,
        startsAt: romeInstant(FRIDAY, "20:00"),
        partySize: 2,
        customer: { name: "Forced" },
        ignoreCapacity: true,
      },
      fx.session,
    );
    expect(forced.status).toBe(409);
    const movable = await api<{ id: string }>(
      t,
      "POST",
      bookingRoot,
      {
        serviceId: fx.serviceId,
        startsAt: romeInstant("2026-06-13", "19:00"),
        partySize: 2,
        customer: { name: "Movable" },
        source: "walk_in",
      },
      fx.session,
    );
    expect(movable.status).toBe(201);
    const update = await api(
      t,
      "PATCH",
      `${bookingRoot}/${movable.body.id}`,
      { startsAt: romeInstant(FRIDAY, "20:30"), ignoreCapacity: true },
      fx.session,
    );
    expect(update.status).toBe(409);
    const reopen = await api(
      t,
      "POST",
      `${bookingRoot}/${old.body.id}/actions`,
      { action: "reopen" },
      fx.session,
    );
    expect(reopen.status).toBe(409);
  });

  it("serializes publication against reopening a completed overlapping visit", async () => {
    const fx = await createFixture(t);
    const root = `/api/v1/restaurants/${fx.restaurantId}/bookings`;
    const old = await api<{ id: string }>(
      t,
      "POST",
      root,
      {
        serviceId: fx.serviceId,
        startsAt: romeInstant(FRIDAY, "19:00"),
        partySize: 2,
        customer: { name: "Reopen Race" },
        source: "walk_in",
      },
      fx.session,
    );
    expect(old.status).toBe(201);
    for (const action of ["seat", "complete"]) {
      expect(
        (await api(t, "POST", `${root}/${old.body.id}/actions`, { action }, fx.session)).status,
      ).toBe(200);
    }
    const draft = await event(fx, "reopen-race", { startTime: "20:00" });
    expect(draft.status).toBe(201);
    const [publish, reopen] = await Promise.all([
      api(t, "PATCH", `${path(fx)}/${draft.body.id}`, { published: true }, fx.session),
      api(t, "POST", `${root}/${old.body.id}/actions`, { action: "reopen" }, fx.session),
    ]);
    expect([publish.status === 200, reopen.status === 200].filter(Boolean)).toHaveLength(1);
    expect([publish.status, reopen.status]).toContain(409);
  });

  it("blocks overlapping ordinary visits with zero event bookings but allows the exact ending boundary", async () => {
    const fx = await createFixture(t);
    const created = await event(fx, "visit-boundary", {
      startTime: "19:30",
      durationMinutes: 60,
      published: true,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const overlapping = await api(
      t,
      "POST",
      bookingPath(fx),
      guestBooking(fx, {
        startsAt: romeInstant(FRIDAY, "19:00"),
      }),
    );
    expect(overlapping.status).toBe(409);
    const separate = await createFixture(t);
    const endsAt = await event(separate, "second-boundary", {
      startTime: "22:00",
      durationMinutes: 60,
      published: true,
    });
    expect(endsAt.status, JSON.stringify(endsAt.body)).toBe(201);
    const exact = await api(
      t,
      "POST",
      bookingPath(separate),
      guestBooking(separate, {
        startsAt: romeInstant(FRIDAY, "20:00"),
      }),
    );
    expect(exact.status, JSON.stringify(exact.body)).toBe(201);
  });

  it("uses the full overnight visit, including the previous serviceDate, and keeps 1 January as arrival date", async () => {
    const fx = await createFixture(t);
    // The test clock is June: explicitly admit the New Year dates without changing overlap semantics.
    const policy = await api(
      t,
      "PUT",
      `/api/v1/restaurants/${fx.restaurantId}/policy`,
      { maxAdvanceDays: 300 },
      fx.session,
    );
    expect(policy.status).toBe(200);
    const ordinary = await api<{ id: string }>(
      t,
      "POST",
      `/api/v1/restaurants/${fx.restaurantId}/services`,
      {
        name: "Late Dinner",
        weeklyHours: {
          mon: [{ start: "22:00", end: "02:00" }],
          tue: [{ start: "22:00", end: "02:00" }],
          wed: [{ start: "22:00", end: "02:00" }],
          thu: [{ start: "22:00", end: "02:00" }],
          fri: [{ start: "22:00", end: "02:00" }],
          sat: [{ start: "22:00", end: "02:00" }],
          sun: [{ start: "22:00", end: "02:00" }],
        },
        slotIntervalMinutes: 30,
        durationMinutes: 180,
        maxCoversPerSlot: 20,
      },
      fx.session,
    );
    expect(ordinary.status, JSON.stringify(ordinary.body)).toBe(201);
    const earlier = await api<{ id: string; serviceDate: string }>(
      t,
      "POST",
      bookingPath(fx),
      guestBooking(fx, {
        serviceId: ordinary.body.id,
        startsAt: "2026-12-31T22:00:00.000Z",
      }),
    );
    expect(earlier.status, JSON.stringify(earlier.body)).toBe(201);
    expect(earlier.body.serviceDate).toBe("2026-12-31");
    const blocked = await event(fx, "new-year-blocked", {
      date: "2027-01-01",
      startTime: "00:30",
      durationMinutes: 180,
      published: true,
    });
    expect(blocked.status).toBe(409);
    const january = await createFixture(t);
    const fresh = await event(january, "new-year-arrival", {
      date: "2027-01-01",
      startTime: "00:30",
      durationMinutes: 180,
      published: true,
    });
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(201);
    const fetched = await api<{ event: { date: string; startsAt: string; endsAt: string } }>(
      t,
      "GET",
      publicPath(january, "new-year-arrival"),
    );
    expect(fetched.status).toBe(200);
    expect(fetched.body.event.date).toBe("2027-01-01");
    expect(fetched.body.event.startsAt).toBe("2026-12-31T23:30:00.000Z");
    expect(fetched.body.event.endsAt).toBe("2027-01-01T02:30:00.000Z");
  });

  it("does not offer an event slot to an ordinary null-service waitlist entry", async () => {
    const fx = await createFixture(t);
    const policy = await api(
      t,
      "PUT",
      `/api/v1/restaurants/${fx.restaurantId}/policy`,
      { waitlistEnabled: true },
      fx.session,
    );
    expect(policy.status).toBe(200);
    const created = await event(fx, "waitlist-separation", { published: true });
    expect(created.status).toBe(201);
    const joined = await api(t, "POST", `/api/public/v1/restaurants/${fx.slug}/waitlist`, {
      serviceDate: FRIDAY,
      partySize: 2,
      preferredTime: "20:00",
      guest: { name: "Ordinary Guest", email: "ordinary@example.com", phone: "+39 340 1112223" },
    });
    expect(joined.status, JSON.stringify(joined.body)).toBe(201);
    const offered = await api(
      t,
      "POST",
      `/api/v1/restaurants/${fx.restaurantId}/waitlist/${(joined.body as { id: string }).id}/offer`,
      { serviceId: created.body.serviceId, startsAt: created.body.startsAt },
      fx.session,
    );
    expect(offered.status).toBe(409);
  });

  it("never redirects an event waitlist entry to an ordinary service or a different event", async () => {
    const fx = await createFixture(t);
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
    const a = await event(fx, "only-event-a", { published: true });
    const b = await event(fx, "only-event-b", { startTime: "23:00", published: true });
    expect([a.status, b.status]).toEqual([201, 201]);
    const joined = await api<{ id: string }>(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/waitlist`,
      {
        serviceId: a.body.serviceId,
        serviceDate: FRIDAY,
        preferredTime: "20:00",
        partySize: 2,
        guest: { name: "Event Guest", email: "event@example.com", phone: "+39 340 1112223" },
      },
    );
    expect(joined.status, JSON.stringify(joined.body)).toBe(201);
    for (const [serviceId, startsAt] of [
      [fx.serviceId, romeInstant(FRIDAY, "20:00")],
      [b.body.serviceId, b.body.startsAt],
    ] as const) {
      const offered = await api(
        t,
        "POST",
        `/api/v1/restaurants/${fx.restaurantId}/waitlist/${joined.body.id}/offer`,
        { serviceId, startsAt },
        fx.session,
      );
      expect(offered.status).toBe(409);
    }
  });

  it("retains an event referenced by both joined and offered waitlist service IDs", async () => {
    const fx = await createFixture(t);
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
    const created = await event(fx, "offered-reference", { published: true });
    expect(created.status).toBe(201);
    const joined = await api<{ id: string }>(
      t,
      "POST",
      `/api/public/v1/restaurants/${fx.slug}/waitlist`,
      {
        serviceId: created.body.serviceId,
        serviceDate: FRIDAY,
        preferredTime: "20:00",
        partySize: 2,
        guest: { name: "Waiting Guest", email: "waiting@example.com", phone: "+39 340 1112223" },
      },
    );
    expect(joined.status, JSON.stringify(joined.body)).toBe(201);
    // Both references point to this event; this does not isolate offeredServiceId alone.
    const offer = await api(
      t,
      "POST",
      `/api/v1/restaurants/${fx.restaurantId}/waitlist/${joined.body.id}/offer`,
      { serviceId: created.body.serviceId, startsAt: created.body.startsAt },
      fx.session,
    );
    expect(offer.status, JSON.stringify(offer.body)).toBe(200);
    for (const [method, suffix, body] of [
      ["PATCH", `/${created.body.id}`, { published: false }],
      ["DELETE", `/${created.body.id}`, undefined],
    ] as const) {
      const attempt = await api(t, method, `${path(fx)}${suffix}`, body, fx.session);
      expect(attempt.status).toBe(409);
    }
  });

  it("observes a join blocked on the calendar guard until deletion commits, then refuses the stale service", async () => {
    const fx = await createFixture(t);
    const created = await event(fx, "held-delete", { published: true });
    expect(created.status).toBe(201);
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
    const holder = new pg.Client({ connectionString: t.ctx.env.DATABASE_URL });
    const observer = new pg.Client({ connectionString: t.ctx.env.DATABASE_URL });
    await holder.connect();
    await observer.connect();
    let active = false;
    try {
      await holder.query("begin");
      active = true;
      const { rows } = await holder.query<{ pid: number }>("select pg_backend_pid() as pid");
      const pid = rows[0]?.pid;
      if (pid === undefined) throw new Error("holder backend PID missing");
      await holder.query("select pg_advisory_xact_lock(hashtext($1), 0)", [fx.restaurantId]);
      await holder.query("delete from special_event where id = $1", [created.body.id]);
      await holder.query("delete from service where id = $1", [created.body.serviceId]);
      const joining = api(t, "POST", `/api/public/v1/restaurants/${fx.slug}/waitlist`, {
        serviceId: created.body.serviceId,
        serviceDate: FRIDAY,
        preferredTime: "20:00",
        partySize: 2,
        guest: { name: "Blocked Join", email: "blocked-join@example.com" },
      });
      try {
        let blocked = false;
        // Check the actual Postgres wait graph, rather than assuming Promise.all scheduled the race.
        for (let attempt = 0; attempt < 50; attempt += 1) {
          const result = await observer.query<{ blocked: boolean }>(
            `select exists(
              select 1 from pg_stat_activity
              where pid <> $1 and wait_event_type = 'Lock'
                and $1 = any(pg_blocking_pids(pid))
            ) as blocked`,
            [pid],
          );
          if (result.rows[0]?.blocked) {
            blocked = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(blocked, "join did not demonstrably wait for the restaurant calendar lock").toBe(
          true,
        );
      } finally {
        await holder.query("commit");
        active = false;
      }
      const result = await joining;
      expect([404, 409]).toContain(result.status);
      expect(result.status).not.toBe(500);
    } finally {
      if (active) await holder.query("rollback");
      await observer.end();
      await holder.end();
    }
  });
});
