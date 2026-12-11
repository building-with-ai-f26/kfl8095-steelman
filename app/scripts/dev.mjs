// `npm run dev`: runs the service, the web app's dev server, and the fetcher
// (M4e-3) side by side, and stops all three when one stops or you press Ctrl+C.
//
// The service always takes port 3000 here, whatever PORT says, because the
// web app's dev server sends /api requests there (web/vite.config.ts). The
// fetcher takes port 3002. It starts with almost no environment, and without
// app/.env, because it refuses to start when it is given DATABASE_URL or a
// key (server/src/fetcher/settings.ts).

import { spawn } from "node:child_process";
import { join } from "node:path";
import process from "node:process";

const app = join(import.meta.dirname, "..");

const children = [
  spawn("npm", ["run", "dev", "--workspace", "@steelman/server"], {
    stdio: "inherit",
    env: { ...process.env, PORT: "3000" },
  }),
  spawn("npm", ["run", "dev", "--workspace", "@steelman/web"], { stdio: "inherit" }),
  spawn(join(app, "node_modules", ".bin", "tsx"), ["watch", join(app, "server", "src", "fetcher-main.ts")], {
    stdio: "inherit",
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "development", PORT: "3002" },
  }),
];

function stopAll() {
  for (const child of children) child.kill();
}

for (const child of children) child.on("exit", stopAll);
process.on("SIGINT", stopAll);
process.on("SIGTERM", stopAll);
