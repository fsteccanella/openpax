import { z } from "zod";
import { idSchema, instantSchema, localDateSchema, localTimeSchema, slugSchema } from "./common.js";
import { publicWidgetConfigDtoSchema } from "./widget.js";

export const createSpecialEventInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  slug: slugSchema,
  description: z.string().max(5000).nullable().optional(),
  baseServiceId: idSchema,
  date: localDateSchema,
  startTime: localTimeSchema,
  durationMinutes: z.number().int().min(15).max(600),
  published: z.boolean().default(false),
});
export type CreateSpecialEventInput = z.infer<typeof createSpecialEventInputSchema>;

export const updateSpecialEventInputSchema = createSpecialEventInputSchema
  .omit({
    slug: true,
    published: true,
  })
  .partial()
  .extend({ published: z.boolean().optional() });
export type UpdateSpecialEventInput = z.infer<typeof updateSpecialEventInputSchema>;

export const specialEventDtoSchema = z.object({
  id: idSchema,
  restaurantId: idSchema,
  serviceId: idSchema,
  baseServiceId: idSchema,
  name: z.string(),
  slug: slugSchema,
  description: z.string().nullable(),
  date: localDateSchema,
  startTime: localTimeSchema,
  durationMinutes: z.number().int(),
  published: z.boolean(),
  timezone: z.string(),
  startsAt: instantSchema,
  endsAt: instantSchema,
  publicUrl: z.string(),
  createdAt: instantSchema,
  updatedAt: instantSchema,
});
export type SpecialEventDto = z.infer<typeof specialEventDtoSchema>;

export const publicSpecialEventDtoSchema = specialEventDtoSchema.omit({
  restaurantId: true,
  baseServiceId: true,
  published: true,
  createdAt: true,
  updatedAt: true,
});
export type PublicSpecialEventDto = z.infer<typeof publicSpecialEventDtoSchema>;

export const publicSpecialEventResponseSchema = z.object({
  event: publicSpecialEventDtoSchema,
  config: publicWidgetConfigDtoSchema,
});
export type PublicSpecialEventResponse = z.infer<typeof publicSpecialEventResponseSchema>;
