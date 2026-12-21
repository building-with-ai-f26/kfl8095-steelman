// The `production` fixture (K-04, Dec 17): the service started as production
// starts it with AI turned off, as a process of its own from main.ts, with the
// settings the container and Terraform give it then. It has no AI queue and no
// Stripe, and its environment is production. Only its database, its address,
// and its keys are the test's own.
//
// Signing in would send a real email, so before the process starts, the same
// person signs in through a service in this process that keeps its emails in
// memory (as support/sign-in.ts does), on the same database, address, and
// cookie secret. The session is then good for both.

import { spawn } from "node:child_process";
import { join } from "node:path";
import { test as base, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { sql } from "kysely";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../server/src/app.ts";
import { createDatabase } from "../../server/src/db/database.ts";
import { outboxEmail } from "../../server/test/support/outbox.ts";
import type { Sent } from "../../server/test/support/outbox.ts";
import { copyTemplate, dropDatabase } from "./board.ts";
import { freePort } from "./sign-in.ts";

const APP = join(import.meta.dirname, "../..");
/** Not a secret: it signs cookies in a throwaway test database only. */
const SECRET = "e2e-only-signing-key-not-a-secret-000000000000";
const EMAIL = "pat@school.example.edu";
export const USERNAME = "pat_q";

export interface ProductionSite {
  /** The steelman every new account is given (M-09), which has sources. Its Owner is the person signed in. */
  starter: string;
  /** A space the person owns. */
  space: string;
  /** A new browser session signed in as the person, at this width. */
  browse(width: number): Promise<Page>;
  /** Every console error and uncaught exception so far. */
  errors: string[];
}

export const test = base.extend<{ production: ProductionSite }>({
  production: async ({ browser }, use) => {
    const databaseUrl = await copyTemplate();
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;

    const outbox: Sent[] = [];
    const before = buildApp({
      clock: createFakeClock(new Date()),
      ids: createSeededIds(1217),
      database: createDatabase(databaseUrl.href),
      mode: "production",
      signIn: { origin, secret: SECRET, email: outboxEmail(outbox) },
    });
    const ask = async (url: string, payload: object, cookie = "") => {
      const response = await before.inject({ method: "POST", url, headers: { origin, cookie }, payload });
      expect(response.statusCode, `${url}: ${response.body}`).toBe(200);
      return response;
    };
    await ask("/api/auth/email-otp/send-verification-otp", { email: EMAIL, type: "sign-in" });
    const signedIn = await ask("/api/auth/sign-in/email-otp", { email: EMAIL, otp: outbox.at(-1)!.code });
    const session = [signedIn.headers["set-cookie"]].flat().find((header) => /session_token=[^;]+/.test(header ?? ""))!.split(";")[0]!;
    await ask("/api/auth/update-user", { username: USERNAME }, session);
    const space = createSeededIds(1218).itemId();
    await ask("/api/spaces", { id: space, name: "Debate club" }, session);
    await before.close();

    // Every switch is on, so only the service's having no queue can be what hides AI. The tour has been shown.
    const db = createDatabase(databaseUrl.href);
    const { id: starter } = await db.selectFrom("board").innerJoin("board_member as m", "m.board_id", "board.id").innerJoin("account as a", "a.id", "m.account_id").select("board.id").where("a.username", "=", USERNAME).executeTakeFirstOrThrow();
    await db.updateTable("board").set({ ai_on: true }).execute();
    await db.updateTable("space").set({ ai_on: true, ai_checks: true, ai_drafts: true }).execute();
    await sql`update account set ai_on = true, tour_seen_at = now()`.execute(db);
    await db.destroy();

    const running = spawn(process.execPath, [join(APP, "node_modules/tsx/dist/cli.mjs"), join(APP, "server/src/main.ts")], {
      cwd: APP,
      // Nothing from this shell but where programs are: no .env, key, or setting reaches it.
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
        APP_ENVIRONMENT: "production",
        PORT: String(port),
        WEB_DIRECTORY: process.env.E2E_WEB_DIRECTORY,
        DATABASE_URL: databaseUrl.href,
        APP_ORIGIN: origin,
        BETTER_AUTH_SECRET: SECRET,
        RESEND_API_KEY: "re_not_a_key_and_never_used",
        EMAIL_FROM: "Steelman <sign-in@steelman.test>",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let said = "";
    for (const stream of [running.stdout, running.stderr]) stream.on("data", (chunk) => (said += String(chunk)));
    const ended = new Promise<void>((resolve) => running.once("exit", () => resolve()));
    const errors: string[] = [];
    try {
      await expect.poll(async () => (await fetch(`${origin}/api/health`).catch(() => null))?.status ?? said, { timeout: 30_000 }).toBe(200);

      await use({
        starter,
        space,
        errors,
        async browse(width) {
          const context: BrowserContext = await browser.newContext({ baseURL: origin, viewport: { width, height: 900 } });
          const [name, value] = [session.slice(0, session.indexOf("=")), session.slice(session.indexOf("=") + 1)];
          await context.addCookies([{ name, value, url: origin }]);
          const page = await context.newPage();
          // The page asks for the test accounts, which production doesn't have, and the browser logs the 404.
          page.on("console", (message) => message.type() === "error" && !message.location().url.endsWith("/api/test-users") && errors.push(`${message.text()} ${message.location().url}`));
          page.on("pageerror", (error) => errors.push(error.message));
          return page;
        },
      });
    } finally {
      for (const context of browser.contexts()) await context.close();
      running.kill();
      await ended;
      await dropDatabase(databaseUrl);
    }
    expect(errors, "Console errors").toEqual([]);
  },
});

export { expect };
