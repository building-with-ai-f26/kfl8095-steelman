import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { outboxEmail } from "../support/outbox.ts";

// What a link to Steelman shows when it's pasted into a message (M6-4, L-10): the real web app, built into a folder
// of its own and served the way production serves it. The tags are the Open Graph ones that Slack, iMessage, and
// others read, and X's own one for a large picture.

const tag = (html: string, name: string) => html.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`))?.[1];

describe("a link's preview", () => {
  let webDirectory = "";
  let app: FastifyInstance | undefined;
  let html = "";

  beforeAll(async () => {
    webDirectory = await mkdtemp(join(tmpdir(), "steelman-link-preview-"));
    await build({ root: join(import.meta.dirname, "../../../web"), mode: "test", logLevel: "warn", build: { outDir: webDirectory, emptyOutDir: true } });
    app = buildApp({
      clock: createFakeClock(new Date("2026-12-16T12:00:00Z")),
      ids: createSeededIds(3601),
      mode: "production",
      webDirectory,
      signIn: { origin: "https://steelman.example.org", secret: "test-only-signing-key-not-a-secret-0000000000", email: outboxEmail([]) },
    });
    await app.ready();
    html = (await app.inject({ method: "GET", url: "/" })).body;
  }, 120_000);
  afterAll(async () => {
    await app?.close();
    await rm(webDirectory, { recursive: true, force: true });
  });

  test("M6-4, L-10: the preview has a title and a description of one sentence", () => {
    expect(tag(html, "og:title")).toBe("Steelman");
    expect(tag(html, "og:description")).toBe("Build the strongest case for every side, together.");
    expect(tag(html, "description")).toBe(tag(html, "og:description"));
    expect(tag(html, "og:type")).toBe("website");
    expect(tag(html, "twitter:card")).toBe("summary_large_image");
  });

  test("M6-4, L-10: its picture has a whole address, which answers with a PNG of 1200 by 630", async () => {
    const image = tag(html, "og:image")!;
    expect(image).toMatch(/^https:\/\/steelman\.example\.org\/assets\/[\w-]+\.png$/);
    const response = await app!.inject({ method: "GET", url: new URL(image).pathname });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("image/png");
    expect([response.rawPayload.readUInt32BE(16), response.rawPayload.readUInt32BE(20)]).toEqual([1200, 630]);
    expect([tag(html, "og:image:width"), tag(html, "og:image:height")]).toEqual(["1200", "630"]);
    expect(tag(html, "og:image:alt")).toMatch(/\.$/);
  });

  test("M6-4, L-10, M-06: every address has the same preview, so a private steelman's link gives nothing away", async () => {
    for (const url of ["/b/demo-board-1", "/b/no-such-board", "/s/aaaaaaaaaaaaaaaaaaaa", "/sign-in"]) expect((await app!.inject({ method: "GET", url })).body, url).toBe(html);
  });
});
