import type {
  CreateSpecialEventInput,
  SpecialEventDto,
  UpdateSpecialEventInput,
} from "@openpax/shared";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { CalendarDays, Copy, ExternalLink, PartyPopper, Pencil, Plus, Trash } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  Field,
  Input,
  Select,
  Textarea,
  useConfirm,
  useToast,
} from "@/components/ui";
import { ApiClientError, api } from "@/lib/api";
import { meQuery, restaurantQuery, servicesQuery, specialEventsQuery } from "@/lib/queries";
import { formatDate } from "@/lib/utils";

export const Route = createFileRoute("/_app/r/$restaurantId/events")({
  loader: ({ context, params }) =>
    Promise.all([
      context.queryClient.ensureQueryData(specialEventsQuery(params.restaurantId)),
      context.queryClient.ensureQueryData(servicesQuery(params.restaurantId)),
      context.queryClient.ensureQueryData(restaurantQuery(params.restaurantId)),
    ]),
  component: EventsPage,
});

function EventsPage() {
  const { t, i18n } = useTranslation();
  const { restaurantId } = Route.useParams();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const formId = useId();
  const { data: events } = useSuspenseQuery(specialEventsQuery(restaurantId));
  const { data: services } = useSuspenseQuery(servicesQuery(restaurantId));
  const { data: restaurant } = useSuspenseQuery(restaurantQuery(restaurantId));
  const { data: me } = useSuspenseQuery(meQuery());
  const role = me.restaurants.find((r) => r.id === restaurantId)?.role;
  const canWrite = role === "owner" || role === "manager";
  const [editing, setEditing] = useState<SpecialEventDto | null | "new">(null);
  const invalidate = async () => {
    await qc.invalidateQueries({ queryKey: ["restaurant", restaurantId, "events"] });
    await qc.invalidateQueries({ queryKey: ["restaurant", restaurantId, "services"] });
  };
  const save = useMutation({
    mutationFn: (form: CreateSpecialEventInput | UpdateSpecialEventInput) =>
      editing === "new"
        ? api.post<SpecialEventDto>(`/api/v1/restaurants/${restaurantId}/events`, form)
        : api.patch<SpecialEventDto>(
            `/api/v1/restaurants/${restaurantId}/events/${editing?.id}`,
            form,
          ),
    onSuccess: async () => {
      await invalidate();
      setEditing(null);
      toast.success(t("app.saved"));
    },
    onError: (e) => toast.error(eventError(e, t)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/api/v1/restaurants/${restaurantId}/events/${id}`),
    onSuccess: invalidate,
    onError: (e) => toast.error(eventError(e, t)),
  });
  const togglePublished = (event: SpecialEventDto) =>
    api
      .patch(`/api/v1/restaurants/${restaurantId}/events/${event.id}`, {
        published: !event.published,
      })
      .then(invalidate)
      .catch((e) => toast.error(eventError(e, t)));
  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t("events.copied"));
    } catch {
      toast.error(t("app.error"));
    }
  };

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-stone-950">{t("events.title")}</h1>
          <p className="mt-1 text-sm text-stone-500">{t("events.description")}</p>
        </div>
        {canWrite ? (
          <Button icon={<Plus />} onClick={() => setEditing("new")}>
            {t("events.add")}
          </Button>
        ) : null}
      </div>
      <Card flush={events.length > 0}>
        {events.length === 0 ? (
          <EmptyState icon={<PartyPopper />} title={t("events.empty")}>
            {canWrite ? t("events.emptyHint") : ""}
          </EmptyState>
        ) : (
          <ul className="divide-y divide-stone-100">
            {[...events]
              .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
              .map((event) => {
                const past = event.endsAt < new Date().toISOString();
                return (
                  <li
                    key={event.id}
                    className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:px-5"
                  >
                    <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
                      <CalendarDays className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="font-semibold text-stone-900">{event.name}</h2>
                        <Badge size="sm">
                          {past
                            ? t("events.past")
                            : event.published
                              ? t("events.published")
                              : t("events.draft")}
                        </Badge>
                      </div>
                      <p className="mt-1 text-sm text-stone-500">
                        {formatDate(event.date, i18n.language, {
                          weekday: "short",
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}{" "}
                        · {event.startTime} · {event.durationMinutes} min
                      </p>
                      <p className="mt-1 truncate text-xs text-stone-400">
                        {t("events.baseService")}:{" "}
                        {services.find((s) => s.id === event.baseServiceId)?.name ?? "—"}
                      </p>
                      {event.published ? (
                        <a
                          href={event.publicUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-1 inline-flex items-center gap-1 text-sm text-brand-700 hover:underline"
                        >
                          <ExternalLink className="size-3.5" />
                          {event.publicUrl}
                        </a>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {event.published ? (
                        <Button
                          size="sm"
                          variant="outline"
                          icon={<Copy />}
                          onClick={() => void copyLink(event.publicUrl)}
                        >
                          {t("events.copyLink")}
                        </Button>
                      ) : null}
                      {canWrite ? (
                        <>
                          <Button
                            size="sm"
                            variant={event.published ? "secondary" : "success"}
                            onClick={() => void togglePublished(event)}
                          >
                            {event.published ? t("events.unpublish") : t("events.publish")}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            icon={<Pencil />}
                            onClick={() => setEditing(event)}
                          >
                            {t("app.edit")}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<Trash />}
                            className="text-red-700"
                            disabled={remove.isPending}
                            onClick={async () => {
                              if (
                                await confirm({
                                  title: t("app.confirmDelete"),
                                  description: t("events.deleteHint"),
                                  confirmLabel: t("app.delete"),
                                })
                              )
                                remove.mutate(event.id);
                            }}
                          >
                            {t("app.delete")}
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </li>
                );
              })}
          </ul>
        )}
      </Card>
      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === "new" ? t("events.add") : t("events.edit")}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)}>
              {t("app.cancel")}
            </Button>
            <Button type="submit" form={formId} loading={save.isPending}>
              {t("app.save")}
            </Button>
          </>
        }
      >
        {editing !== null ? (
          <EventForm
            key={editing === "new" ? "new" : editing.id}
            id={formId}
            event={editing === "new" ? null : editing}
            services={services}
            restaurantSlug={restaurant.slug}
            onSubmit={(body) => save.mutate(body)}
            t={t}
          />
        ) : null}
      </Dialog>
    </div>
  );
}

function EventForm({
  id,
  event,
  services,
  restaurantSlug,
  onSubmit,
  t,
}: {
  id: string;
  event: SpecialEventDto | null;
  services: Array<{ id: string; name: string; active: boolean }>;
  restaurantSlug: string;
  onSubmit: (v: CreateSpecialEventInput | UpdateSpecialEventInput) => void;
  t: (key: string) => string;
}) {
  const selectableServices = services.filter(
    (service) => service.active || service.id === event?.baseServiceId,
  );
  return (
    <form
      id={id}
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const body = {
          name: String(f.get("name")),
          ...(event ? {} : { slug: String(f.get("slug")) }),
          description: String(f.get("description") || "") || null,
          baseServiceId: String(f.get("baseServiceId")),
          date: String(f.get("date")),
          startTime: String(f.get("startTime")),
          durationMinutes: Number(f.get("durationMinutes")),
        };
        onSubmit(body);
      }}
      className="grid gap-4 sm:grid-cols-2"
    >
      <Field label={t("events.name")} required>
        <Input name="name" required maxLength={80} defaultValue={event?.name} />
      </Field>
      <Field
        label={t("events.slug")}
        hint={event ? t("events.slugImmutable") : `/book/${restaurantSlug}/events/...`}
        required
      >
        <Input
          name="slug"
          required
          pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
          disabled={!!event}
          defaultValue={event?.slug}
        />
      </Field>
      <Field
        label={t("events.baseService")}
        hint={t("events.inheritance")}
        className="sm:col-span-2"
        required
      >
        <Select name="baseServiceId" required defaultValue={event?.baseServiceId ?? ""}>
          <option value="" disabled>
            {t("events.selectService")}
          </option>
          {selectableServices.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("events.date")} required>
        <Input type="date" name="date" required defaultValue={event?.date} />
      </Field>
      <Field label={t("events.startTime")} required>
        <Input type="time" name="startTime" required defaultValue={event?.startTime} />
      </Field>
      <Field label={t("events.duration")} hint={t("events.durationHint")} required>
        <Input
          type="number"
          name="durationMinutes"
          min={15}
          max={600}
          step={15}
          required
          defaultValue={event?.durationMinutes ?? 120}
        />
      </Field>
      <Field label={t("events.descriptionField")} className="sm:col-span-2">
        <Textarea name="description" maxLength={5000} defaultValue={event?.description ?? ""} />
      </Field>
    </form>
  );
}

function eventError(error: unknown, t: (key: string) => string) {
  if (error instanceof ApiClientError) {
    const key = `events.errors.${error.code}`;
    const translated = t(key);
    if (translated !== key) return translated;
    if (error.code === "event_conflict") return t("events.errors.event_conflict");
    if (error.code === "event_in_use") return t("events.errors.event_in_use");
  }
  return t("app.error");
}
