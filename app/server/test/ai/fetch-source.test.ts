// Opening a source (M4a-1, K-02): the address rule runs again on every
// redirect, the connection goes only to the address that was checked, and a
// source stops at a size limit and a time limit. Every reply here comes from
// a pretend network (fake-network.ts).

import { gzipSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { fetchSource, FETCH_LIMITS } from "../../src/ai/fetch-source.ts";
import { isBlockedAddress } from "../../src/ai/address.ts";
import { fakeNetwork, redirect, reply, steppingClock } from "./fake-network.ts";

const page = "<p>An invented page with a little text.</p>";
const clock = steppingClock();

describe("redirects", () => {
  test("M4a-1, K-02: a redirect to the metadata server is refused, and nothing connects to it", async () => {
    const net = fakeNetwork({ "public.example": ["93.184.215.14"] }, (url) => (url.hostname === "public.example" ? redirect("http://169.254.169.254/computeMetadata/v1/") : reply(200, page)));
    const result = await fetchSource("https://public.example/a", net, clock);
    expect(result).toMatchObject({ ok: false, reason: "address_refused" });
    expect(net.connect.calls.map((call) => call.url)).toEqual(["https://public.example/a"]);
  });

  test("M4a-1, K-02: a redirect to a name that resolves to a private address is refused", async () => {
    const net = fakeNetwork({ "public.example": ["93.184.215.14"], "inside.example": ["10.0.0.1"] }, () => redirect("https://inside.example/admin"));
    const result = await fetchSource("https://public.example/a", net, clock);
    expect(result).toMatchObject({ ok: false, reason: "address_refused" });
    expect(net.connect.calls).toHaveLength(1);
  });

  test("M4a-1, K-02: a scheme-relative redirect to 127.0.0.1 is refused", async () => {
    const net = fakeNetwork({ "public.example": ["93.184.215.14"] }, () => redirect("//127.0.0.1/"));
    expect(await fetchSource("https://public.example/a", net, clock)).toMatchObject({ ok: false, reason: "address_refused" });
    expect(net.connect.calls).toHaveLength(1);
  });

  test.each(["file:///etc/passwd", "data:text/html,hello"])("M4a-1, K-02: a redirect to %s is not a web address", async (location) => {
    const net = fakeNetwork({ "public.example": ["93.184.215.14"] }, () => redirect(location));
    expect(await fetchSource("https://public.example/a", net, clock)).toMatchObject({ ok: false, reason: "not_a_web_address" });
    expect(net.connect.calls).toHaveLength(1);
  });

  test("M4a-1, K-02: a relative redirect resolves against the current address, and the old reply is closed first", async () => {
    const net = fakeNetwork({ "public.example": ["93.184.215.14"] }, (url) => (url.pathname === "/a/old" ? redirect("../new?x=1", 301) : reply(200, page)));
    const result = await fetchSource("https://public.example/a/old", net, clock);
    expect(result).toMatchObject({ ok: true, finalUrl: "https://public.example/new?x=1", status: 200 });
    expect(net.connect.calls.map((call) => call.url)).toEqual(["https://public.example/a/old", "https://public.example/new?x=1"]);
    expect(net.connect.calls[0]!.reply.cancelled).toBe(true);
  });

  test("M4a-1, K-02: three redirects are followed and a fourth is refused", async () => {
    const net = fakeNetwork({ "public.example": ["93.184.215.14"] }, (_url, call) => redirect(`/hop${call + 1}`));
    const result = await fetchSource("https://public.example/hop0", net, clock);
    expect(result).toMatchObject({ ok: false, reason: "too_many_redirects" });
    expect(net.connect.calls).toHaveLength(4);
    expect(net.connect.calls.every((call) => call.reply.cancelled)).toBe(true);

    const three = fakeNetwork({ "public.example": ["93.184.215.14"] }, (_url, call) => (call < 3 ? redirect(`/hop${call + 1}`) : reply(200, page)));
    expect(await fetchSource("https://public.example/hop0", three, clock)).toMatchObject({ ok: true, finalUrl: "https://public.example/hop3" });
  });

  test("M4a-1, K-02: a name that rebinds to 127.0.0.1 after a redirect is refused on the second hop", async () => {
    const net = fakeNetwork({ "flip.example": [["8.8.8.8"], ["127.0.0.1"]] }, (url) => (url.pathname === "/" ? redirect("/again") : reply(200, page)));
    const result = await fetchSource("https://flip.example/", net, clock);
    expect(result).toMatchObject({ ok: false, reason: "address_refused" });
    expect(net.resolve.calls).toEqual(["flip.example", "flip.example"]);
    expect(net.connect.calls).toHaveLength(1);
    for (const call of net.connect.calls) expect(isBlockedAddress(call.pinned.address, call.pinned.family)).toBe(false);
    expect(net.connect.calls[0]!.pinned).toEqual({ address: "8.8.8.8", family: 4 });
  });

  test("M4a-1, K-02: an IP literal connects to exactly that address, with no lookup", async () => {
    const net = fakeNetwork({}, () => reply(200, page));
    expect(await fetchSource("https://8.8.8.8/x", net, clock)).toMatchObject({ ok: true });
    expect(net.resolve.calls).toEqual([]);
    expect(net.connect.calls[0]!.pinned).toEqual({ address: "8.8.8.8", family: 4 });
  });
});

describe("size and encoding", () => {
  const chunk = new Uint8Array(64 * 1024).fill(0x61);

  test("M4a-1, K-02: a body over the size limit stops at exactly the limit", async () => {
    const net = fakeNetwork({ "big.example": ["93.184.215.14"] }, () => ({ status: 200, headers: { "content-type": "text/plain" }, chunks: [chunk, chunk, chunk], hangBody: true }));
    const result = await fetchSource("https://big.example/", net, clock, { ...FETCH_LIMITS, maxBytes: 100_000 });
    expect(result).toMatchObject({ ok: false, reason: "too_big", bytes: 100_000 });
    expect(net.connect.calls[0]!.reply.cancelled).toBe(true);
  });

  test("M4a-1, K-02: a Content-Length over the limit is refused before any of the body is read", async () => {
    const net = fakeNetwork({ "big.example": ["93.184.215.14"] }, () => ({ status: 200, headers: { "content-type": "text/plain", "content-length": "500000" }, chunks: [chunk], hangBody: true }));
    const result = await fetchSource("https://big.example/", net, clock, { ...FETCH_LIMITS, maxBytes: 100_000 });
    expect(result).toMatchObject({ ok: false, reason: "too_big", bytes: 0 });
    expect(net.connect.calls[0]!.reply.cancelled).toBe(true);
  });

  test("M4a-1, K-02: a gzip body is unpacked and read", async () => {
    const body = gzipSync(Buffer.from(page));
    const net = fakeNetwork({ "zip.example": ["93.184.215.14"] }, () => ({ status: 200, headers: { "content-type": "text/html", "content-encoding": "gzip" }, chunks: [body] }));
    const result = await fetchSource("https://zip.example/", net, clock);
    expect(result.ok).toBe(true);
    if (result.ok) expect(new TextDecoder().decode(result.body)).toBe(page);
  });

  test("M4a-1, K-02: a gzip body that unpacks past the size limit is too big", async () => {
    const bomb = gzipSync(Buffer.alloc(1_000_000, 0x61));
    expect(bomb.length).toBeLessThan(100_000);
    const net = fakeNetwork({ "zip.example": ["93.184.215.14"] }, () => ({ status: 200, headers: { "content-type": "text/html", "content-encoding": "gzip" }, chunks: [bomb] }));
    expect(await fetchSource("https://zip.example/", net, clock, { ...FETCH_LIMITS, maxBytes: 100_000 })).toMatchObject({ ok: false, reason: "too_big" });
  });

  test("M4a-1, K-02: a body in an encoding the reader can't unpack is refused", async () => {
    const net = fakeNetwork({ "zip.example": ["93.184.215.14"] }, () => ({ status: 200, headers: { "content-type": "text/html", "content-encoding": "zstd" }, chunks: [chunk] }));
    const result = await fetchSource("https://zip.example/", net, clock);
    expect(result).toMatchObject({ ok: false, reason: "unsupported_kind" });
    if (!result.ok) expect(result.detail).toContain("compressed body");
    expect(net.connect.calls[0]!.reply.cancelled).toBe(true);
  });

  test("M4a-1, K-02: a kind of file the reader can't turn into text is refused unread, and a PDF is kept", async () => {
    const image = fakeNetwork({ "img.example": ["93.184.215.14"] }, () => ({ status: 200, headers: { "content-type": "image/png" }, chunks: [chunk] }));
    expect(await fetchSource("https://img.example/", image, clock)).toMatchObject({ ok: false, reason: "unsupported_kind", contentType: "image/png" });
    expect(image.connect.calls[0]!.reply.cancelled).toBe(true);

    const pdf = fakeNetwork({ "pdf.example": ["93.184.215.14"] }, () => ({ status: 200, headers: { "content-type": "application/octet-stream" }, chunks: [new TextEncoder().encode("%PDF-1.7 invented")] }));
    expect(await fetchSource("https://pdf.example/paper", pdf, clock)).toMatchObject({ ok: true, contentType: "application/pdf" });
  });
});

describe("time, status, and the one retry", () => {
  test("M4a-1, K-02: a connection that never answers stops at the time limit, and is tried once more", async () => {
    const net = fakeNetwork({ "slow.example": ["93.184.215.14"] }, () => "never");
    const started = performance.now();
    const result = await fetchSource("https://slow.example/", net, clock, { ...FETCH_LIMITS, timeLimitMs: 50 });
    expect(result).toMatchObject({ ok: false, reason: "timeout", tries: 2 });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("M4a-1, K-02: a body that stops arriving stops at the time limit", async () => {
    const net = fakeNetwork({ "slow.example": ["93.184.215.14"] }, () => ({ status: 200, headers: { "content-type": "text/html" }, chunks: [new Uint8Array(10)], hangBody: true }));
    expect(await fetchSource("https://slow.example/", net, clock, { ...FETCH_LIMITS, timeLimitMs: 50 })).toMatchObject({ ok: false, reason: "timeout", tries: 2 });
  });

  test("M4a-1, K-02: a lookup that never answers stops at the time limit", async () => {
    const net = fakeNetwork({ "slow.example": "never" }, () => reply(200, page));
    const started = performance.now();
    expect(await fetchSource("https://slow.example/", net, clock, { ...FETCH_LIMITS, timeLimitMs: 50 })).toMatchObject({ ok: false, reason: "timeout", tries: 2 });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("M4a-1, K-02: a server error and then a page is read on the second try", async () => {
    const net = fakeNetwork({ "flaky.example": ["93.184.215.14"] }, (_url, call) => (call === 0 ? reply(503) : reply(200, page)));
    expect(await fetchSource("https://flaky.example/", net, clock)).toMatchObject({ ok: true, tries: 2 });
    expect(net.connect.calls[0]!.reply.cancelled).toBe(true);
  });

  test("M4a-1, K-02: two server errors give a server error", async () => {
    const net = fakeNetwork({ "down.example": ["93.184.215.14"] }, () => reply(503));
    expect(await fetchSource("https://down.example/", net, clock)).toMatchObject({ ok: false, reason: "server_error", tries: 2 });
  });

  test.each([404, 410])("M4a-1, K-02: a %i is a dead link at once, with no retry", async (status) => {
    const net = fakeNetwork({ "old.example": ["93.184.215.14"] }, () => reply(status, "<p>Not found.</p>"));
    expect(await fetchSource("https://old.example/story", net, clock)).toMatchObject({ ok: false, reason: "dead_link", tries: 1 });
  });

  test.each([401, 403, 429])("M4a-1, K-02: a %i means the site turned the reader away, with no retry", async (status) => {
    const net = fakeNetwork({ "wall.example": ["93.184.215.14"] }, () => reply(status));
    expect(await fetchSource("https://wall.example/", net, clock)).toMatchObject({ ok: false, reason: "blocked", tries: 1 });
  });

  test("M4a-1, K-02: a challenge page that answers 200 is blocked", async () => {
    const net = fakeNetwork({ "wall.example": ["93.184.215.14"] }, () => reply(200, page, { "cf-mitigated": "challenge" }));
    expect(await fetchSource("https://wall.example/", net, clock)).toMatchObject({ ok: false, reason: "blocked" });
  });

  test("M4a-1, K-02: a name that doesn't exist on both tries is a dead link", async () => {
    const net = fakeNetwork({}, () => reply(200, page));
    expect(await fetchSource("https://gone.example/", net, clock)).toMatchObject({ ok: false, reason: "dead_link", tries: 2 });
    expect(net.connect.calls).toHaveLength(0);
  });

  test("M4a-1, K-02: a refused address is not tried again", async () => {
    const net = fakeNetwork({}, () => reply(200, page));
    expect(await fetchSource("http://127.0.0.1/", net, clock)).toMatchObject({ ok: false, reason: "address_refused", tries: 1 });
    expect(net.connect.calls).toHaveLength(0);
  });

  test("M4a-1, K-02: the time a fetch took comes from the clock it was given", async () => {
    const net = fakeNetwork({ "public.example": ["93.184.215.14"] }, () => reply(200, page));
    expect(await fetchSource("https://public.example/", net, steppingClock(1234))).toMatchObject({ ok: true, fetchMs: 1234, tries: 1 });
  });
});
