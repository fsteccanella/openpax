export interface Route {
  slug: string;
  eventSlug: string | null;
  token: string | null;
  /** What the token in the URL refers to. */
  tokenKind: "manage" | "waitlist" | "feedback";
  embedded: boolean;
  instanceId: string | null;
  lang: string | null;
}

export function parseRoute(pathname: string, search: string): Route {
  const params = new URLSearchParams(search);
  const match = pathname.match(
    /^\/book\/([^/]+)(?:\/events\/([^/]+)|\/(manage|waitlist|feedback)\/([^/]+))?\/?$/,
  );
  const slug = match?.[1] ?? params.get("slug") ?? "";
  const eventSlug = match?.[2] ? decodeURIComponent(match[2]) : null;
  const kind = match?.[3] ?? params.get("kind") ?? "manage";
  const token = match?.[4] ?? params.get("token");

  return {
    slug: decodeURIComponent(slug),
    eventSlug,
    token: token ? decodeURIComponent(token) : null,
    tokenKind: kind === "waitlist" ? "waitlist" : kind === "feedback" ? "feedback" : "manage",
    embedded: params.get("embed") === "1",
    instanceId: params.get("id"),
    lang: params.get("lang"),
  };
}
