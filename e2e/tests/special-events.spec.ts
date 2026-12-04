import { expect, test } from "@playwright/test";
import { onboardOwner } from "./helpers.js";

test("published event deep link books through the widget and appears in staff bookings", async ({
  page,
  baseURL,
}) => {
  const owner = await onboardOwner(page, "Events E2E");
  const root = `/api/v1/restaurants/${owner.restaurantId}`;
  const services = await page.request.get(`${root}/services`);
  expect(services.status()).toBe(200);
  const entries = (await services.json()) as Array<Record<string, unknown> & { id: string }>;
  const baseServiceId = entries[0]?.id;
  if (!baseServiceId) throw new Error("starter service missing");
  const limited = await page.request.put(`${root}/services/${baseServiceId}`, {
    data: { ...entries[0], maxCoversPerSlot: 2 },
  });
  expect(limited.status(), await limited.text()).toBe(200);
  const policy = await page.request.put(`${root}/policy`, { data: { waitlistEnabled: true } });
  expect(policy.status(), await policy.text()).toBe(200);
  const date = new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10);
  const slug = `e2e-dinner-${Date.now()}`;
  await page.goto(`/r/${owner.restaurantId}/events`);
  await page.getByRole("button", { name: "Create event" }).click();
  const form = page.getByRole("dialog");
  await form.locator('input[name="name"]').fill("One Night Dinner");
  await form.locator('input[name="slug"]').fill(slug);
  await form.locator('select[name="baseServiceId"]').selectOption(baseServiceId);
  await form.locator('input[name="date"]').fill(date);
  await form.locator('input[name="startTime"]').fill("20:00");
  await form.getByRole("button", { name: "Save" }).click();
  const row = page.locator("li", { hasText: "One Night Dinner" });
  await expect(row.getByText("Draft")).toBeVisible();
  await row.getByRole("button", { name: "Edit" }).click();
  await form.locator('textarea[name="description"]').fill("Chef's special dinner");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toHaveCount(0);
  expect(
    (await page.request.get(`/api/public/v1/restaurants/${owner.slug}/events/${slug}`)).status(),
  ).toBe(404);
  await row.getByRole("button", { name: "Publish" }).click();
  await expect(row.getByText("Published")).toBeVisible();
  const publicEventPath = `/api/public/v1/restaurants/${owner.slug}/events/${slug}`;
  await expect.poll(async () => (await page.request.get(publicEventPath)).status()).toBe(200);
  const published = await page.request.get(publicEventPath);
  expect(published.status(), await published.text()).toBe(200);
  const { event: draft } = (await published.json()) as { event: { serviceId: string } };
  const staffEvents = await page.request.get(`${root}/events`);
  expect(staffEvents.status()).toBe(200);
  const saved = ((await staffEvents.json()) as Array<{ slug: string; publicUrl: string }>).find(
    (item) => item.slug === slug,
  );
  const expectedPublicUrl = `${baseURL}/book/${owner.slug}/events/${slug}`;
  expect(saved?.publicUrl).toBe(expectedPublicUrl);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await row.getByRole("button", { name: "Copy link" }).click();
  await expect.poll(() => page.evaluate("navigator.clipboard.readText()")).toBe(expectedPublicUrl);
  const guest = await page.context().newPage();
  await guest.goto(`${baseURL}/book/${owner.slug}/events/${slug}?lang=en`);
  await expect(guest.getByText("One Night Dinner").first()).toBeVisible();
  await guest.setViewportSize({ width: 390, height: 844 });
  expect(
    await guest.evaluate(
      "document.documentElement.scrollWidth <= document.documentElement.clientWidth",
    ),
  ).toBe(true);
  await guest.screenshot({ path: "/tmp/opencode/openpax-events-pg/event-landing-mobile.png" });
  const slot = guest.locator(".slot:not(:disabled)").first();
  await expect(slot).toBeVisible();
  await slot.click();
  await guest.getByRole("button", { name: "Continue" }).click();
  await guest.getByRole("textbox", { name: "Full name" }).fill("Event Guest");
  await guest.getByRole("textbox", { name: "Email" }).fill("event-guest@example.com");
  await guest.getByRole("textbox", { name: "Phone" }).fill("+39 333 1234567");
  await guest.getByRole("button", { name: "Confirm booking" }).click();
  await expect(guest.getByRole("heading", { name: "Booking confirmed" })).toBeVisible();
  const code = (await guest.locator(".code").textContent())?.trim();
  const list = await page.request.get(`${root}/bookings?date=${date}`);
  expect(list.status()).toBe(200);
  const bookings = (await list.json()).items as Array<{
    confirmationCode: string;
    serviceId: string;
  }>;
  expect(bookings).toContainEqual(
    expect.objectContaining({ confirmationCode: code, serviceId: draft.serviceId }),
  );
  const waiting = await page.context().newPage();
  await waiting.goto(`${baseURL}/book/${owner.slug}/events/${slug}?lang=en`);
  await expect(waiting.locator(".slot:not(:disabled)")).toHaveCount(0);
  await waiting.getByRole("button", { name: "Join the waitlist" }).click();
  await waiting.getByRole("textbox", { name: "Full name" }).fill("Waiting Event Guest");
  await waiting.getByRole("textbox", { name: "Email" }).fill("waiting-event@example.com");
  await waiting.getByRole("textbox", { name: "Phone" }).fill("+39 340 7654321");
  await waiting.getByRole("button", { name: "Put me on the list" }).click();
  await expect(waiting.getByRole("heading", { name: "You're on the waitlist" })).toBeVisible();
  await waiting.close();
  await guest.close();
});

test("staff can pick and book a published event in the ordinary booking form", async ({ page }) => {
  const owner = await onboardOwner(page, "Staff Events E2E");
  const root = `/api/v1/restaurants/${owner.restaurantId}`;
  const services = (await (await page.request.get(`${root}/services`)).json()) as Array<{
    id: string;
  }>;
  const date = new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10);
  const created = await page.request.post(`${root}/events`, {
    data: {
      name: "Staff Special",
      slug: `staff-special-${Date.now()}`,
      baseServiceId: services[0]?.id,
      date,
      startTime: "20:00",
      durationMinutes: 120,
      published: true,
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const event = (await created.json()) as { serviceId: string };
  await page.goto(`/r/${owner.restaurantId}/today?date=${date}`);
  await page.getByRole("button", { name: "New booking" }).first().click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Date").fill(date);
  await form.getByLabel("Guest name").fill("Staff Event Guest");
  await form.getByLabel("Phone").fill("+39 333 2223334");
  await form.getByRole("tab", { name: "Staff Special" }).click();
  await form.getByRole("button", { name: /^20:00/ }).click();
  await form.getByRole("button", { name: "Create booking" }).click();
  await expect(page.locator("li", { hasText: "Staff Event Guest" })).toBeVisible();
  const list = await page.request.get(`${root}/bookings?date=${date}`);
  expect(list.status()).toBe(200);
  expect((await list.json()).items).toContainEqual(
    expect.objectContaining({ serviceId: event.serviceId }),
  );
});
