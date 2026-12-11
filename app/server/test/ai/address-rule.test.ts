// The address rule (M4a-1, K-02): only http and https, only ports 80 and 443,
// and never this machine, a private network, a link-local address, or the
// metadata server, however the address is spelled.

import { describe, expect, test } from "vitest";
import { checkAddress, checkResolved, isBlockedAddress, isLocalNetwork } from "../../src/ai/address.ts";
import { fakeResolve } from "./fake-network.ts";

const tricks = [
  // This machine, by name.
  "localhost", "LOCALHOST", "localhost.", "a.localhost", "localhost%2e", "ⓛⓞⓒⓐⓛⓗⓞⓢⓣ",
  // 127.0.0.1 in other spellings.
  "127.0.0.1", "2130706433", "0x7f000001", "0177.0.0.1", "017700000001", "127.1", "0x7f.1",
  "127.000.000.001", "%31%32%37.0.0.1", "１２７.０.０.１",
  // IPv6 loopback, mapped, compatible, and translated forms.
  "[::1]", "[::1]:80", "[0:0:0:0:0:0:0:1]", "[::]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]",
  "[::127.0.0.1]", "[::ffff:0:7f00:1]", "[2002:7f00:1::]", "[64:ff9b::7f00:1]", "[64:ff9b::a9fe:a9fe]",
  "[2001:0:4136:e378:8000:63bf:3fff:fdd2]",
  // Private networks and other special ranges.
  "10.0.0.1", "167772161", "0x0a000001", "172.16.0.1", "192.168.1.1", "100.64.0.1", "100.100.100.200",
  "224.0.0.1", "255.255.255.255", "0", "0.0.0.0",
  // The metadata server, by address and by name.
  "169.254.169.254", "169.254.169.254.", "2852039166", "0xa9fea9fe", "[::ffff:a9fe:a9fe]",
  "metadata.google.internal", "METADATA.GOOGLE.INTERNAL.", "metadata",
  // Private and link-local IPv6.
  "[fd20:ce::254]", "[fd00:ec2::254]", "[fe80::1]", "[ff02::1]",
];

describe("the address rule", () => {
  test.each(tricks)("M4a-1, K-02: http://%s/ is refused", (host) => {
    const result = checkAddress(`http://${host}/`);
    expect(result).toMatchObject({ ok: false, reason: "address_refused" });
  });

  test.each(tricks)("M4a-1, K-02: https://%s/report is refused", (host) => {
    expect(checkAddress(`https://${host}/report`)).toMatchObject({ ok: false, reason: "address_refused" });
  });

  test.each(["http://u:p@example.com/", "http://user@example.com/", "http://example.com:8080/", "https://example.com:22/"])(
    "M4a-1, K-02: %s is refused for its user name or port",
    (locator) => {
      expect(checkAddress(locator)).toMatchObject({ ok: false, reason: "address_refused" });
    },
  );

  test.each(["ftp://x", "file:///etc/passwd", "data:text/html,x", "doi:10.1000/x", "mailto:a@b.example", "www.example.org/report", "javascript:alert(1)"])(
    "M4a-1, K-02: %s is not a web address",
    (locator) => {
      expect(checkAddress(locator)).toMatchObject({ ok: false, reason: "not_a_web_address" });
    },
  );

  test.each(["Smith 2020, p. 4", "", "   ", "The council's annual report"])("M4a-1, K-02: %j is not a link", (locator) => {
    expect(checkAddress(locator)).toMatchObject({ ok: false, reason: "no_link" });
  });

  test("M4a-1, K-02: a public address and a public name pass, and the name is kept for the lookup", () => {
    expect(checkAddress("https://8.8.8.8/")).toMatchObject({ ok: true, host: "8.8.8.8", literal: { address: "8.8.8.8", family: 4 } });
    expect(checkAddress("https://News.Example.org./story?id=4")).toMatchObject({ ok: true, host: "news.example.org", literal: null });
    expect(checkAddress("http://example.org:80/")).toMatchObject({ ok: true });
    expect(checkAddress("https://example.org:443/")).toMatchObject({ ok: true });
    expect(checkAddress("https://[2606:4700::1111]/")).toMatchObject({ ok: true, literal: { address: "2606:4700::1111", family: 6 } });
  });

  test("M4a-1, K-02: every refusal says why in a sentence", () => {
    for (const locator of ["http://127.1/", "ftp://x", "Smith 2020, p. 4", "http://example.com:8080/"]) {
      const result = checkAddress(locator);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.detail).toMatch(/^[A-Z].*\.$/);
    }
  });

  test("M4a-1, K-02: the block list covers the ranges an embedded IPv4 address hides in", () => {
    expect(isBlockedAddress("::ffff:0:a00:1", 6)).toBe(true);
    expect(isBlockedAddress("192.88.99.1", 4)).toBe(true);
    expect(isBlockedAddress("198.18.0.1", 4)).toBe(true);
    expect(isBlockedAddress("8.8.8.8", 4)).toBe(false);
    expect(isBlockedAddress("2606:4700::1111", 6)).toBe(false);
  });
});

describe("a name that resolves to a trick address", () => {
  const never = new AbortController().signal;

  test("M4a-1, K-02: a public name that resolves to a private address is refused", async () => {
    const resolve = fakeResolve({ "inside.example": ["10.0.0.1"] });
    expect(await checkResolved("inside.example", resolve, never, [])).toMatchObject({ ok: false, reason: "address_refused" });
  });

  test("M4a-1, K-02: a name with one public and one loopback answer is refused", async () => {
    const resolve = fakeResolve({ "mixed.example": ["8.8.8.8", "127.0.0.1"] });
    expect(await checkResolved("mixed.example", resolve, never, [])).toMatchObject({ ok: false, reason: "address_refused" });
  });

  test.each(["::1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "fd20:ce::254"])("M4a-1, K-02: a name whose only answer is %s is refused", async (address) => {
    const resolve = fakeResolve({ "six.example": [address] });
    expect(await checkResolved("six.example", resolve, never, [])).toMatchObject({ ok: false, reason: "address_refused" });
  });

  test("M4a-1, K-02: an address on this machine's own IPv6 /64 or IPv4 subnet is refused", async () => {
    const local = [
      { address: "2001:4860:1:2::5", family: 6 as const, netmask: "ffff:ffff:ffff:ffff::" },
      { address: "81.2.69.10", family: 4 as const, netmask: "255.255.255.0" },
    ];
    expect(isLocalNetwork("2001:4860:1:2:aaaa::1", 6, local)).toBe(true);
    expect(isLocalNetwork("81.2.69.200", 4, local)).toBe(true);
    expect(isLocalNetwork("2001:4860:1:3::1", 6, local)).toBe(false);
    expect(isLocalNetwork("81.2.70.1", 4, local)).toBe(false);
    const resolve = fakeResolve({ "neighbour.example": ["2001:4860:1:2:aaaa::1"], "router.example": ["81.2.69.1"], "public.example": ["81.2.70.1"] });
    expect(await checkResolved("neighbour.example", resolve, never, local)).toMatchObject({ ok: false, reason: "address_refused" });
    expect(await checkResolved("router.example", resolve, never, local)).toMatchObject({ ok: false, reason: "address_refused" });
    expect(await checkResolved("public.example", resolve, never, local)).toMatchObject({ ok: true, address: { address: "81.2.70.1", family: 4 } });
  });

  test("M4a-1, K-02: a name that doesn't exist is a dead-link try, to be tried once more", async () => {
    const resolve = fakeResolve({});
    expect(await checkResolved("gone.example", resolve, never, [])).toMatchObject({ ok: false, reason: "dead_link_try" });
  });

  test("M4a-1, K-02: a lookup that never answers stops at the time limit", async () => {
    const resolve = fakeResolve({ "slow.example": "never" });
    const started = performance.now();
    const result = await checkResolved("slow.example", resolve, AbortSignal.timeout(50), []);
    expect(result).toMatchObject({ ok: false, reason: "timeout" });
    expect(performance.now() - started).toBeLessThan(500);
  });
});
