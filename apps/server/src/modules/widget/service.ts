import { area, bookingPolicy, widgetConfig } from "@openpax/db";
import { type PublicWidgetConfigDto, SUPPORTED_LOCALES } from "@openpax/shared";
import { and, asc, eq } from "drizzle-orm";
import type { AppContext, RestaurantRow } from "../../context.js";
import { ApiError } from "../../lib/errors.js";
import { listServices } from "../restaurants/service.js";

export async function buildPublicWidgetConfig(
  ctx: AppContext,
  r: RestaurantRow,
): Promise<PublicWidgetConfigDto> {
  const [[cfg], [policy], services, areas] = await Promise.all([
    ctx.db.select().from(widgetConfig).where(eq(widgetConfig.restaurantId, r.id)).limit(1),
    ctx.db.select().from(bookingPolicy).where(eq(bookingPolicy.restaurantId, r.id)).limit(1),
    listServices(ctx, r.id),
    ctx.db
      .select({ id: area.id, name: area.name })
      .from(area)
      .where(and(eq(area.restaurantId, r.id), eq(area.active, true)))
      .orderBy(asc(area.sortOrder), asc(area.name)),
  ]);
  if (!cfg || !policy) throw ApiError.notFound("Restaurant");
  return {
    restaurant: {
      name: r.name,
      slug: r.slug,
      timezone: r.timezone,
      locale: r.locale as PublicWidgetConfigDto["restaurant"]["locale"],
      currency: r.currency,
      address: r.address,
      phone: r.phone,
      email: r.email,
    },
    widget: {
      primaryColor: cfg.primaryColor,
      logoUrl: cfg.logoUrl,
      defaultLocale: cfg.defaultLocale as PublicWidgetConfigDto["widget"]["defaultLocale"],
      locales: [...SUPPORTED_LOCALES],
      requirePhone: cfg.requirePhone,
      requireEmail: cfg.requireEmail,
      requirePrivacyConsent: cfg.requirePrivacyConsent,
      welcomeMessage: cfg.welcomeMessage,
      termsUrl: cfg.termsUrl,
      privacyUrl: cfg.privacyUrl,
    },
    services: services
      .filter((x) => x.active)
      .map(({ id, name, minPartySize, maxPartySize }) => ({
        id,
        name,
        minPartySize,
        maxPartySize,
      })),
    areas,
    policy: {
      minPartySize: policy.minPartySize,
      maxPartySize: policy.maxPartySize,
      maxAdvanceDays: policy.maxAdvanceDays,
      minLeadMinutes: policy.minLeadMinutes,
      autoConfirm: policy.autoConfirm,
      waitlistEnabled: policy.waitlistEnabled,
    },
  };
}
