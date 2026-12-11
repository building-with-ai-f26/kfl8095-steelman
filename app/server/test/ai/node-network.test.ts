// The real connection (M4a-1, K-02) goes only to the address that was
// checked, while the request still names the host it asked for. This test
// uses a server on this machine's loopback address and no outside network.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, test } from "vitest";
import { nodeConnect, nodeLocalAddresses } from "../../src/ai/node-network.ts";

let server: Server;
let port: number;
const seen: { host?: string; encoding?: string; cookie?: string; agent?: string }[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    seen.push({ host: request.headers.host, encoding: request.headers["accept-encoding"], cookie: request.headers.cookie, agent: request.headers["user-agent"] });
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("pinned");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

test("M4a-1, K-02: a made-up name connects to the pinned address, and the request keeps the name", async () => {
  const response = await nodeConnect(new URL(`http://made-up.invalid:${port}/x`), { address: "127.0.0.1", family: 4 }, AbortSignal.timeout(5000));
  expect(response.status).toBe(200);
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toBe("pinned");
  expect(seen.at(-1)).toEqual({ host: `made-up.invalid:${port}`, encoding: "identity", cookie: undefined, agent: expect.stringContaining("source-reader") });
});

test("M4a-1, K-02: this machine's own addresses are listed with their netmasks", () => {
  const local = nodeLocalAddresses();
  expect(local).toContainEqual({ address: "127.0.0.1", family: 4, netmask: "255.0.0.0" });
});
