// The fetcher's start command (M4e-3, K-02): `node server/dist/fetcher.mjs` in
// the container, built from this file by scripts/build.mjs, with the PDF child
// (ai/pdf-child.mjs) copied beside it. It is the service's image with a third
// start command (plans/decisions/010).
//
// It reads APP_ENVIRONMENT, HOST, and PORT, and nothing else. Before it
// listens, it checks that it holds no database address and no secret
// (fetcher/settings.ts) and stops at once if it does, with one sentence on
// stderr that holds no value, so a deploy with a bad setting never takes
// traffic.

import { nodeConnect, nodeLocalAddresses, nodeResolve } from "./ai/node-network.ts";
import { pdfToText } from "./ai/pdf.ts";
import { buildFetcher } from "./fetcher/server.ts";
import { readFetcherSettings } from "./fetcher/settings.ts";
import { systemClock } from "./system.ts";

// Deployed means what it means for the service and the runner: the container sets WEB_DIRECTORY, and only
// `npm run dev` says development.
const deployed = process.env.NODE_ENV !== "development" && Boolean(process.env.WEB_DIRECTORY);

const settings = readFetcherSettings(process.env, { deployed });
if (!settings.ok) {
  console.error(settings.sentence);
  process.exit(1);
}

const fetcher = buildFetcher({
  network: { resolve: nodeResolve, connect: nodeConnect, localAddresses: nodeLocalAddresses() },
  clock: systemClock,
  pdfToText: (bytes) => pdfToText(bytes),
});

// In the container the fetcher listens on every address (HOST=0.0.0.0, PORT=8080). On a laptop, this machine only.
const port = Number(process.env.PORT || 3002);
const host = process.env.HOST || "127.0.0.1";
await fetcher.listen({ port, host });
console.log(`Steelman fetcher listening on http://${host}:${port} (${settings.value.environment})`);
