// This machine's own network (M4a-1, K-02). Every Mac and Linux machine lists
// the IPv6 loopback ::1 as a /128. Read as a /64, it would cover the IPv4-mapped
// range, and Node's BlockList would then refuse every public IPv4 address.

import { describe, expect, test } from "vitest";
import { checkResolved, isLocalNetwork, type LocalAddress } from "../../src/ai/address.ts";
import { fetchSource } from "../../src/ai/fetch-source.ts";
import { nodeLocalAddresses } from "../../src/ai/node-network.ts";
import { fakeNetwork, fakeResolve, reply, steppingClock } from "./fake-network.ts";

const loopbackOnly: LocalAddress[] = [
  { address: "127.0.0.1", family: 4, netmask: "255.0.0.0" },
  { address: "::1", family: 6, netmask: "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff" },
  { address: "fe80::1%lo0", family: 6, netmask: "ffff:ffff:ffff:ffff::" },
];

const never = new AbortController().signal;

describe("a machine that lists the IPv6 loopback", () => {
  test.each(["8.8.8.8", "1.1.1.1", "93.184.215.14"])("M4a-1, K-02: the public IPv4 address %s is not on this machine's network", (address) => {
    expect(isLocalNetwork(address, 4, loopbackOnly)).toBe(false);
    expect(isLocalNetwork(address, 4, nodeLocalAddresses())).toBe(false);
  });

  test("M4a-1, K-02: a name that resolves to a public IPv4 address passes on a machine with ::1", async () => {
    const resolve = fakeResolve({ "news.example": ["93.184.215.14"] });
    expect(await checkResolved("news.example", resolve, never, loopbackOnly)).toMatchObject({ ok: true });
    expect(await checkResolved("news.example", resolve, never, nodeLocalAddresses())).toMatchObject({ ok: true });
  });

  test("M4a-1, K-02: a source at a public name and at a public IPv4 literal is read on a machine with ::1", async () => {
    const net = fakeNetwork({ "news.example": ["93.184.215.14"] }, () => reply(200, "<p>An invented page.</p>"), loopbackOnly);
    expect(await fetchSource("https://news.example/story", net, steppingClock())).toMatchObject({ ok: true });
    expect(await fetchSource("https://8.8.8.8/", net, steppingClock())).toMatchObject({ ok: true });
  });

  test("M4a-1, K-02: an IPv6 interface keeps its own prefix, and a prefix wider than /64 is read as /64", () => {
    const local: LocalAddress[] = [
      { address: "2001:4860:1:2::5", family: 6, netmask: "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ff00" },
      { address: "2a00:1450:4:5::7", family: 6, netmask: "ffff:ffff::" },
    ];
    expect(isLocalNetwork("2001:4860:1:2::22", 6, local)).toBe(true);
    expect(isLocalNetwork("2001:4860:1:2:aaaa::1", 6, local)).toBe(false);
    expect(isLocalNetwork("2a00:1450:4:5:ffff::1", 6, local)).toBe(true);
    expect(isLocalNetwork("2a00:1450:4:6::1", 6, local)).toBe(false);
    expect(isLocalNetwork("8.8.8.8", 4, local)).toBe(false);
  });

  test("M4a-1, K-02: the IPv4-mapped form of a neighbour on this machine's IPv4 subnet is still refused", () => {
    const local: LocalAddress[] = [...loopbackOnly, { address: "81.2.69.10", family: 4, netmask: "255.255.255.0" }];
    expect(isLocalNetwork("::ffff:81.2.69.200", 6, local)).toBe(true);
    expect(isLocalNetwork("81.2.69.200", 4, local)).toBe(true);
    expect(isLocalNetwork("::ffff:8.8.8.8", 6, local)).toBe(false);
  });
});
