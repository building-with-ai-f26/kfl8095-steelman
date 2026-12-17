// The `board` fixture: for each test, a fresh copy of the migrated database
// with the demo board in it, and the real service on its own port, serving
// both the API and the built web app. The service's clock is fake, so a test
// moves it to bring the next shared order due; the browser's clock is
// Playwright's, so a test moves it to bring the next poll due.

import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { test as base, expect } from "@playwright/test";
import type { APIRequestContext, Browser, BrowserContext, Page } from "@playwright/test";
import pg from "pg";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import type { FakeClock } from "@steelman/shared/testing";
import type { IdSource } from "@steelman/shared";
import { buildApp } from "../../server/src/app.ts";
import type { Limits } from "../../server/src/limits.ts";
import { createDatabase } from "../../server/src/db/database.ts";
import type { Db } from "../../server/src/db/database.ts";
import { seedDemoBoard } from "../../server/src/demo-board.ts";
import { fakeGateway } from "../../server/src/runner/gateway.ts";
import type { RecordedAnswer } from "../../server/src/runner/fake-answers.ts";
import { inProcessQueue } from "../../server/src/runner/queue.ts";
import { checkRunner } from "../../server/src/runner/check.ts";
import { wordingDraftRunner } from "../../server/src/runner/wording-draft.ts";
import { argumentDraftRunner } from "../../server/src/runner/argument-draft.ts";
import { sketchRunner } from "../../server/src/runner/sketch.ts";
import type { Reader, ReaderAnswer } from "../../server/src/runner/reader.ts";
import { runJob } from "../../server/src/runner/run.ts";
import type { Environment } from "../../server/src/runner/settings.ts";
import { jobsWith } from "../../server/src/runner/start.ts";
import type { DemoBoard, DemoPerson } from "../../server/src/demo-board.ts";
import { fakePayments } from "../../server/src/payments/stripe.ts";
import type { FakePayments } from "../../server/src/payments/stripe.ts";
import type { PaymentsDependencies } from "../../server/src/payments/purchases.ts";
import { STRIPE_WEBHOOK_PATH } from "../../server/src/payments/webhook.ts";
import { WEBHOOK_SECRET, signed, stripeEvent } from "../../server/test/support/stripe-events.ts";
import { TEMPLATE_DATABASE } from "./global-setup.ts";

const NOON = new Date("2026-11-16T12:00:00Z");
/** How often the board asks for changes (web/src/board/polling.ts). */
export const POLL_MS = 3_000;
/** How long a shared order stands (the board's tick_seconds). */
export const TICK_MS = 60_000;
/** The PostHog key and address a test's service is given when the test asks for analytics. The address can't exist, so nothing reaches PostHog. */
export const TEST_POSTHOG = { key: "phc_test", host: "https://posthog.invalid" };

export interface TestBoard {
  demo: DemoBoard;
  /** The service's clock. */
  clock: FakeClock;
  /** IDs for things a test writes through the API. */
  ids: IdSource;
  /** A new browser session acting as this person, with the board open. */
  open(person: DemoPerson, options?: OpenOptions): Promise<Page>;
  /** Calls the API as this person, the way the second person's browser would. */
  api(person: DemoPerson): Caller;
  /** Every console error and uncaught exception in any page so far. */
  errors: string[];
  /** Gives a person a different role on the board, straight in the database (no screen sets every role yet). */
  setRole(person: DemoPerson, role: "viewer" | "voter" | "contributor" | "editor" | "owner"): Promise<void>;
  /** Sets a space's visibility straight in the database, since no route makes a space public until M3d-20 (M3d-34). */
  setSpaceVisibility(space: string, visibility: string): Promise<void>;
  /** Works straight in the test's database, for what no screen does yet, such as giving a person credits (M4b-4). */
  inDatabase<T>(work: (db: Db) => Promise<T>): Promise<T>;
  /** With `test.use({ jobs })`: lets the fake model answer the oldest step it is holding, and answers how many it held (M4c-5). */
  releaseStep(): number;
  /** With `test.use({ payments: true })`: the fake Stripe the service was given (M4d-7), or null without it. */
  stripe: FakePayments | null;
  /** With `test.use({ payments: true })`: sends the service Stripe's signed event that a started purchase is paid (M4d-7). */
  payPurchase(purchase: string): Promise<void>;
}

/**
 * `test.use({ jobs })` gives the service AI's jobs (M4c-5): an in-process queue and the fake model, in the named
 * environment. `script` says how the fake model answers each of a job's steps: "steps" answers after `stepMs`
 * (300 ms unless set), "hold" waits until the test calls releaseStep(), and "fail" answers the first step on time
 * and fails the second.
 */
export interface JobsOption {
  environment: Environment;
  script?: "steps" | "hold" | "fail";
  stepMs?: number;
  /**
   * The evidence check (M4e-8): the runner reads each link from `pages`, saved pages that never touch the network (a
   * link not there gets no answer), and the fake model answers a check's sources with `answers`, in order. "hold" holds
   * each answer until releaseStep(). Without it, as before, a check fails for want of a runner.
   */
  check?: { pages: Record<string, ReaderAnswer>; answers: readonly RecordedAnswer[] };
  /**
   * A row's wording draft (M4f-4): the runner reads each link from `pages`, as for a check, and the fake model answers
   * each draft with `answers`, in order, or, without them, with its own answer (fakeWordingDraftAnswer), which opens
   * with FAKE_DRAFT_OPENING. "hold" holds each answer until releaseStep(). Without it, as before, a draft fails for want
   * of a runner. `search` plays the draft's search: without it, recorded `answers` search and find nothing.
   */
  wordingDraft?: { pages?: Record<string, ReaderAnswer>; answers?: readonly RecordedAnswer[]; search?: readonly RecordedAnswer[] };
  /**
   * A side's argument draft (M4g-5): the runner reads each link from `pages`, as for a check, and the fake model answers
   * the draft's search and write with `answers`, in order (recorded search results), or, without them, with its own
   * (fakeArgumentDraftAnswer). Each citation's check gets `check`'s answers, or the fake model's own. "hold" holds each
   * answer until releaseStep(). Either draft option also runs the drafts without sources (M4g-7).
   */
  argumentDraft?: { pages?: Record<string, ReaderAnswer>; answers?: readonly RecordedAnswer[] };
}

export interface OpenOptions {
  width?: number;
  /** A touch screen, so `tap()` works, as on a phone. */
  touch?: true;
  /** Makes the browser's navigator.onLine say false, as it does on a machine with only the loopback network. */
  onLine?: false;
  /** Expects links to a board that doesn't exist, so their 404 isn't counted as a console error (M-06). */
  missingBoards?: true;
  /** Expects a board this person may not open, so its 403 isn't counted as a console error (M3a-1's no-access screen). */
  closedBoards?: true;
  /** Sets up the browser session before the board opens: answering an outside address, or changing what the browser says about itself. */
  prepare?: (context: BrowserContext) => Promise<unknown>;
  /** Opens this address instead of the demo board, such as another board's (and doesn't wait for the demo board's question). */
  at?: string;
}

export interface Caller {
  /** The board as this person reads it. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  snapshot(): Promise<any>;
  get(path: string): Promise<unknown>;
  put(path: string, body: unknown): Promise<unknown>;
  post(path: string, body: unknown): Promise<unknown>;
  delete(path: string): Promise<unknown>;
}

export const test = base.extend<{ board: TestBoard; analytics: boolean; limits: Limits | undefined; tour: boolean; jobs: JobsOption | undefined; aiShown: boolean; payments: boolean }>({
  // Without `jobs` the service can start no AI, so since Dec 17 it tells the page nothing about AI and the page shows
  // none. The tests from before then read the AI switches and credits of such a service as they look where AI is on, so
  // the page is told AI is on unless a test says `test.use({ aiShown: false })`. With `jobs`, the service's own answer.
  aiShown: [true, { option: true }],
  // `test.use({ payments: true })` gives the service the fake Stripe (M4d-7), so buying is on. Without it, as before, it's off.
  payments: [false, { option: true }],
  // `test.use({ jobs })` gives the service AI's jobs with the fake model (M4c-5). Without it, as before, there are none.
  jobs: [undefined, { option: true }],
  // `test.use({ analytics: true })` gives the service a PostHog key (M-08). Without it, as when deployed without one, analytics are off.
  analytics: [false, { option: true }],
  // `test.use({ limits })` gives the service its own rate limits, small enough to reach (M-12). Without it, the class trial's.
  limits: [undefined, { option: true }],
  // `test.use({ tour: true })` leaves the demo people never shown the tour (L-02), so it opens on their first board.
  // Without it they've been shown it, so it doesn't cover the board a test is about.
  tour: [false, { option: true }],
  board: async ({ browser, playwright, analytics, limits, tour, jobs, aiShown, payments }, use) => {
    const databaseUrl = await copyTemplate();
    const clock = createFakeClock(NOON);
    const ids = createSeededIds(7);
    const db = createDatabase(databaseUrl.href);
    const demo = await seedDemoBoard(db, clock, ids);
    if (!tour) await db.updateTable("account").set({ tour_seen_at: NOON }).execute();
    await db.destroy();

    const held: (() => void)[] = [];
    const jobsDb = jobs ? createDatabase(databaseUrl.href) : undefined;
    const jobsPiece = jobs && jobsDb ? testJobs(jobs, { db: jobsDb, clock, ids }, held) : undefined;
    const stripe = payments ? fakePayments({ webhookSecret: WEBHOOK_SECRET }) : null;
    // The service's own address, which Stripe's page sends the person back to, is known only once it listens.
    const paying: PaymentsDependencies | undefined = stripe ? { stripe, origin: "", alerts: () => {}, refundAlerts: () => {} } : undefined;
    const app = buildApp({
      clock,
      ids,
      database: createDatabase(databaseUrl.href),
      mode: "test",
      ...(analytics ? { analytics: TEST_POSTHOG } : {}),
      ...(limits ? { limits } : {}),
      ...(jobsPiece ? { jobs: jobsPiece } : {}),
      ...(paying ? { payments: paying } : {}),
    });
    if (aiShown && !jobsPiece) sayAiIsOn(app);
    serveWebApp(app);
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (address === null || typeof address === "string") throw new Error("The service has no port");
    const origin = `http://127.0.0.1:${address.port}`;
    if (paying) paying.origin = origin;

    const errors: string[] = [];
    const requests: APIRequestContext[] = [];
    const board: TestBoard = {
      demo,
      clock,
      ids,
      errors,
      open: (person, options) => openAs(browser, origin, demo, person, errors, options),
      async setRole(person, role) {
        const roles = createDatabase(databaseUrl.href);
        await roles.updateTable("board_member").set({ role }).where("board_id", "=", demo.board).where("account_id", "=", demo.people[person]).execute();
        await roles.destroy();
      },
      async setSpaceVisibility(space, visibility) {
        const spaces = createDatabase(databaseUrl.href);
        await spaces.updateTable("space").set({ visibility }).where("id", "=", space).execute();
        await spaces.destroy();
      },
      async inDatabase(work) {
        const direct = createDatabase(databaseUrl.href);
        try {
          return await work(direct);
        } finally {
          await direct.destroy();
        }
      },
      releaseStep() {
        held.shift()?.();
        return held.length;
      },
      stripe,
      async payPurchase(purchase) {
        if (!stripe) throw new Error("The test didn't ask for payments");
        const row = await board.inDatabase((direct) => direct.selectFrom("credit_purchase").select(["stripe_session", "cents"]).where("id", "=", purchase).executeTakeFirstOrThrow());
        const body = stripeEvent("checkout.session.completed", { object: { id: row.stripe_session, client_reference_id: purchase, payment_intent: `pi_test_${purchase}`, amount_total: row.cents, amount_subtotal: row.cents } });
        const response = await app.inject({ method: "POST", url: STRIPE_WEBHOOK_PATH, headers: { "content-type": "application/json; charset=utf-8", "stripe-signature": signed(body, clock.now()) }, payload: body });
        expect(response.statusCode, response.body).toBe(200);
      },
      api(person) {
        const header = { "x-steelman-test-user": demo.people[person] };
        const ready = playwright.request.newContext({ baseURL: `${origin}/api/boards/${demo.board}/`, extraHTTPHeaders: header }).then((context) => {
          requests.push(context);
          return context;
        });
        const send = async (method: "get" | "put" | "post" | "delete", path: string, data?: unknown) => {
          const response = await (await ready)[method](path, data === undefined ? {} : { data });
          expect(response.ok(), `${method.toUpperCase()} ${path}: ${await response.text()}`).toBe(true);
          return response.json();
        };
        return {
          snapshot: () => send("get", `../${demo.board}`),
          get: (path) => send("get", path),
          put: (path, body) => send("put", path, body),
          post: (path, body) => send("post", path, body),
          delete: (path) => send("delete", path),
        };
      },
    };

    await use(board);

    for (const context of browser.contexts()) await context.close();
    for (const request of requests) await request.dispose();
    // A step the fake model still holds is left waiting: it never calls the database again.
    await app.close();
    await jobsDb?.destroy();
    await dropDatabase(databaseUrl);
    expect(errors, "Console errors").toEqual([]);
  },
});

export { expect };

/** AI's jobs for a test's service: the fake model, scripted as `option` says, run in process (M4c-5). */
function testJobs(option: JobsOption, services: { db: Db; clock: FakeClock; ids: IdSource }, held: (() => void)[]) {
  const stepMs = option.stepMs ?? 300;
  const answer = (step: number, fails = false): RecordedAnswer => ({
    delayMs: stepMs,
    costUsd: 0.001,
    outcome: fails ? { kind: "failure", reason: "The fake model failed this step." } : { kind: "answer", output: { step } },
  });
  const answers = {
    test: option.script === "fail" ? [answer(1), answer(2, true)] : [answer(1), answer(2), answer(3)],
    ...(option.check ? { check: option.check.answers } : {}),
    ...(option.wordingDraft?.answers ? { wording_draft: option.wordingDraft.answers } : {}),
    ...(option.wordingDraft?.search ? { "wording_draft:search": option.wordingDraft.search } : {}),
    ...(option.argumentDraft?.answers ? { argument_draft: option.argumentDraft.answers } : {}),
  };
  const wait = option.script === "hold" ? () => new Promise<void>((resolve) => held.push(resolve)) : (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const gateway = fakeGateway({ answers, wait });
  const pages = option.check || option.wordingDraft || option.argumentDraft ? { ...option.check?.pages, ...option.wordingDraft?.pages, ...option.argumentDraft?.pages } : undefined;
  const reader: Reader | undefined = pages ? { read: async (link) => (Object.hasOwn(pages, link) ? pages[link]! : { answered: false }) } : undefined;
  // Each kind's one log line goes nowhere, so the test's output stays clean.
  const kinds = {
    ...(reader && option.check ? { check: checkRunner({ reader, log: () => {} }) } : {}),
    ...(reader && option.wordingDraft ? { wording_draft: wordingDraftRunner({ reader, ids: services.ids, log: () => {} }) } : {}),
    ...(reader && option.argumentDraft ? { argument_draft: argumentDraftRunner({ reader, ids: services.ids, log: () => {} }) } : {}),
    ...(option.wordingDraft || option.argumentDraft ? { wording_sketch: sketchRunner({ ids: services.ids, log: () => {} }), argument_sketch: sketchRunner({ ids: services.ids, log: () => {} }) } : {}),
  };
  const queue = inProcessQueue(async (job) => void (await runJob(services, gateway, job, kinds)));
  return jobsWith(services, queue, option.environment);
}

/** Opens the board in a new browser session, as the given test user. */
async function openAs(browser: Browser, origin: string, demo: DemoBoard, person: DemoPerson, errors: string[], options: OpenOptions = {}): Promise<Page> {
  const context = await browser.newContext({ baseURL: origin, viewport: { width: options.width ?? 1280, height: 900 }, hasTouch: options.touch ?? false });
  // The switch keeps the choice per tab, in sessionStorage (web/src/testUser.ts).
  await context.addInitScript((id) => sessionStorage.setItem("steelman.testUser", id), demo.people[person]);
  if (options.onLine === false) await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "onLine", { get: () => false }));
  await options.prepare?.(context);
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error" && !isExpectedOfflineError(message.text()) && !(options.missingBoards && isMissingBoard(message.text(), message.location().url)) && !(options.closedBoards && isClosedBoard(message.text(), message.location().url))) errors.push(`${person}: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`${person}: ${error.message}`));
  // Time runs as usual, but a test can move it on to the next poll.
  await page.clock.install();
  if (options.at) {
    await page.goto(options.at);
    return page;
  }
  await page.goto(`/b/${demo.board}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Should our library open on Sundays?");
  return page;
}

/** The browser logs the 404 of a link to a board that doesn't exist, which the board screen expects (M-06) when a test says so. */
function isMissingBoard(text: string, url: string): boolean {
  return text.includes("status of 404") && /^\/api\/boards\/[^/?]+$/.test(new URL(url).pathname);
}

/** The browser logs the 403 of a board the person may not open, which the board screen expects when a test says so. */
function isClosedBoard(text: string, url: string): boolean {
  return text.includes("status of 403") && /^\/api\/boards\/[^/?]+$/.test(new URL(url).pathname);
}

/** While a session is offline, the browser itself logs each request that fails. */
function isExpectedOfflineError(text: string): boolean {
  return text.includes("net::ERR_INTERNET_DISCONNECTED");
}

/** Tells the page that checks and drafts can start here, as staging does, for a service that has no queue. Only what the page is told changes: the service still refuses each start. */
export function sayAiIsOn(app: ReturnType<typeof buildApp>): void {
  app.addHook("onSend", async (request, _reply, payload) => (request.url === "/api/config" ? JSON.stringify({ ...JSON.parse(String(payload)), ai: { checks: true, drafts: true } }) : payload));
}

/** The built web app, from the same port as the API, as in production: any path that isn't a file gets the page. */
export function serveWebApp(app: ReturnType<typeof buildApp>): void {
  const directory = process.env.E2E_WEB_DIRECTORY;
  if (!directory) throw new Error("The browser tests' global setup didn't run");
  const types: Record<string, string> = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml", ".png": "image/png" };
  app.get("/*", async (request, reply) => {
    const path = normalize(decodeURIComponent(request.url.split("?")[0]!)).replace(/^(\.\.[/\\])+/, "");
    // A profile's address can end in what looks like a file's extension (/u/lin.zhao), but it's a page (M3d-16).
    const file = extname(path) && !path.startsWith("/u/") ? join(directory, path) : join(directory, "index.html");
    try {
      const body = await readFile(file);
      return reply.type(types[extname(file)] ?? "application/octet-stream").send(body);
    } catch {
      return reply.code(404).send("Not found");
    }
  });
}

export async function copyTemplate(): Promise<URL> {
  const name = `e2e_${randomBytes(6).toString("hex")}`;
  await asAdmin((admin) => admin.query(`create database ${name} template ${TEMPLATE_DATABASE}`));
  const url = new URL(adminUrl());
  url.pathname = `/${name}`;
  return url;
}

export async function dropDatabase(url: URL): Promise<void> {
  await asAdmin((admin) => admin.query(`drop database ${url.pathname.slice(1)} with (force)`));
}

function adminUrl(): string {
  const url = process.env.E2E_DATABASE_URL;
  if (!url) throw new Error("The browser tests' global setup didn't run");
  return url;
}

async function asAdmin(work: (admin: pg.Client) => Promise<unknown>): Promise<void> {
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  try {
    await work(admin);
  } finally {
    await admin.end();
  }
}
