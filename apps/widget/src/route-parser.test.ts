import { describe, expect, it } from "vitest";
import { parseRoute } from "./route-parser.js";

describe("parseRoute", () => {
  it("parses the standard booking root", () => {
    expect(parseRoute("/book/cafe", "")).toMatchObject({
      slug: "cafe",
      eventSlug: null,
      token: null,
      tokenKind: "manage",
    });
  });

  it.each([
    ["manage", "manage"],
    ["waitlist", "waitlist"],
    ["feedback", "feedback"],
  ] as const)("parses legacy %s links", (kind, tokenKind) => {
    expect(parseRoute(`/book/cafe/${kind}/abc123`, "")).toMatchObject({
      slug: "cafe",
      eventSlug: null,
      token: "abc123",
      tokenKind,
    });
  });

  it("parses an event landing route", () => {
    expect(parseRoute("/book/cafe/events/new-years-eve", "")).toMatchObject({
      slug: "cafe",
      eventSlug: "new-years-eve",
      token: null,
    });
  });

  it("keeps the query-string development fallback", () => {
    expect(
      parseRoute("/widget/", "?slug=cafe&token=token123&kind=waitlist&embed=1&id=frame&lang=it"),
    ).toMatchObject({
      slug: "cafe",
      eventSlug: null,
      token: "token123",
      tokenKind: "waitlist",
      embedded: true,
      instanceId: "frame",
      lang: "it",
    });
  });
});
