import Fastify, { LogController } from "fastify";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  accessInput,
  boardSpaceInput,
  reportInput,
  commentReportInput,
  hideInput,
  hideWordingInput,
  memberRoleInput,
  assessmentInput,
  boardIdInput,
  can,
  checkInput,
  draftInput,
  deleteAccountInput,
  usernameChangeInput,
  posthogAssetsHost,
  changesQuery,
  editInput,
  newArgumentInput,
  newCommentInput,
  newOptionInput,
  renameOptionInput,
  renameQuestionInput,
  questionContextBody,
  closingInput,
  inviteInput,
  emailInviteInput,
  inviteRoleInput,
  emailNotificationsInput,
  closedSince,
  newBoardInput,
  newSourceInput,
  newWordingInput,
  sourceInput,
  voteInput,
  agreementInput,
  strongestInput,
  tooManyMessage,
  combineInput,
  itemIdInput,
  separateInput,
  newSpaceInput,
  spaceInviteInput,
  spaceRoleInput,
  spaceSettingsInput,
  spaceVisibilityInput,
  aiSwitchInput,
  purchaseInput,
  spaceAiInput,
} from "@steelman/shared";
import type { EmailInviteDone, AccountJobs, AccountPurchases, RefundPurchaseAnswer, StartPurchaseAnswer, Clock, IdSource, PublicConfig, RefusalReason, Role, StopJobAnswer, TestJobAnswer, CheckStartAnswer, DraftStartAnswer, SideDraftStartAnswer, AiStarts } from "@steelman/shared";
import { createEvents } from "./events.ts";
import type { ServerEvent } from "./events.ts";
import { accessOf, entryTo, joinByLink, spaceClosedFor, spaceShownTo } from "./access.ts";
import { accountSummary, deleteAccount, emailNotifications, exportData, markTourSeen, setEmailNotifications, stopEmails, tourSeen } from "./account.ts";
import { openUnsubscribe } from "./unsubscribe.ts";
import { changeUsername } from "./username.ts";
import { serveWebApp } from "./web.ts";
import { NoSpace, SpaceAdminsPost, createBoard } from "./boards.ts";
import { LIMITS, createLimiter } from "./limits.ts";
import type { LimitName, Limits } from "./limits.ts";
import type { Db } from "./db/database.ts";
import { SESSION_ROUTES, SIGN_IN_ROUTES, createSignIn } from "./sign-in.ts";
import type { SignInDependencies } from "./sign-in.ts";
import { publishOrderIfDue } from "./order.ts";
import { listBoards } from "./list.ts";
import { accountStatistics } from "./statistics.ts";
import { PROFILE_NAME, readProfile } from "./profiles.ts";
import { readChanges, readSnapshot } from "./read.ts";
import { readCheckDetails } from "./check-results.ts";
import { inviteByUsername, listPeople, removeMember, setAccess, setBoardSpace, setRole } from "./sharing.ts";
import { takeInviteEmail } from "./email-limits.ts";
import { cancelInvite, inviteByEmail, listInvites, setInviteRole, takeUpInvite } from "./invites.ts";
import { createSpace, findSpaces, inviteToSpace, joinSpace, listSpacePeople, listSpaces, readMakePublicCounts, readSpace, removeFromSpace, setSpaceAi, setSpaceRole, setSpaceVisibility, updateSpaceSettings } from "./spaces.ts";
import type { SpaceWriteResult } from "./spaces.ts";
import { setCommentReport, setReport, withdrawCommentReport, withdrawReport } from "./reports.ts";
import { addComment, commentLink, deleteComment, reopenThread, resolveThread } from "./comments.ts";
import { hideComment, hideWording, restoreComment, restoreWording } from "./moderation.ts";
import { addOption, deleteOption, renameOption, restoreOption } from "./options.ts";
import { renameQuestion, setQuestionContext } from "./settings.ts";
import { deleteSteelman, deletedFor, eraseSteelman, listDeleted, restoreSteelman } from "./deleted-boards.ts";
import { closeBoard, closingFor, reopenBoard, setClosingTime } from "./closing.ts";
import { boardAiFor, readOwnAi, readSpaceAi, setBoardAi, setOwnAi } from "./ai-switches.ts";
import { balanceOf, readOwnCredits } from "./credits.ts";
import { readHistory } from "./history.ts";
import { combinePreview, combineWording, separateWording, undoStructure } from "./structure.ts";
import { addSource, citeSource, clearUnavailable, editSource, reportUnavailable, unciteSource } from "./sources.ts";
import { setAgreement, setArticulation, setAssessment, setImportance, setStrongest } from "./votes.ts";
import { addArgument, addWording, deleteWording, editWording } from "./writing.ts";
import type { WriteResult } from "./write-path.ts";
import { CHECK } from "./runner/check-model.ts";
import { draftPromptVersion } from "./runner/draft-model.ts";
import type { JobsDependencies, StartAndQueueResult } from "./runner/start.ts";
import { jobsOf, stopJob } from "./runner/jobs.ts";
import { currentPrices, waitingRaises } from "./payments/current-price.ts";
import { packsOnSale, purchasesOf, startPurchase } from "./payments/purchases.ts";
import { finishStartedPurchases } from "./payments/recover.ts";
import { finishUnansweredRefunds, refundPurchase } from "./payments/refunds.ts";
import type { PaymentsDependencies } from "./payments/purchases.ts";
import { STRIPE_WEBHOOK_PATH, WEBHOOK_BODY_MOST, printWebhookAlert, receiveStripeEvent } from "./payments/webhook.ts";

/**
 * - production: what a deployed service runs as. The test-user switch is off.
 * - development: `npm run dev`. Anyone can act as any account, by picking it.
 * - test: the automated tests; behaves like development.
 *
 * Anything that isn't explicitly development or test is production, so a
 * deployment that forgets to say which can't turn the switch on.
 */
export type Mode = "production" | "development" | "test";

/** What the service is handed when it starts. Tests hand in stand-ins. */
export interface AppDependencies {
  clock: Clock;
  ids: IdSource;
  /** The database. Without one, only the health route exists. */
  database?: Db;
  mode?: Mode;
  /** Signing in (M1). Without it, only the test-user switch says who is asking. */
  signIn?: SignInDependencies;
  /** PostHog's project key and address, for the browser (M-08). Without it, the web app sends no analytics. */
  analytics?: NonNullable<PublicConfig["analytics"]>;
  /** The built web app's folder, to serve it from the same address as the API (M1-14a). Without it, the service serves only the API. */
  webDirectory?: string;
  /** Where to write one JSON line per request, as Cloud Logging reads them (M1-14a). Without it, nothing is logged. */
  logs?: NodeJS.WritableStream;
  /**
   * Behind Cloud Run's front end, which appends the caller's address to
   * X-Forwarded-For: the last entry is the caller's (one proxy hop is trusted).
   * Without it, the connection's own address, and the header is ignored.
   */
  behindProxy?: boolean;
  /** The rate limits (architecture §7); the class trial's unless a test sets its own. */
  limits?: Limits;
  /** Where server events go (M2-12). Only the tests change it; otherwise they're posted to PostHog when there's a key. */
  sendEvent?: (event: ServerEvent) => Promise<void>;
  /**
   * AI's jobs (M4c-4): the queue, the environment's name, and a way to start a job and queue it. Without it, AI's
   * queue isn't set up. M4c-5's routes use it.
   */
  jobs?: JobsDependencies;
  /**
   * Buying credits (K-04, M4d-3): Stripe and the site's own address. Without it, buying is off: starting a purchase
   * isn't there, and the purchase list says so.
   */
  payments?: PaymentsDependencies;
}

/**
 * The Content Security Policy (M-07, architecture §7): the page may load only
 * from its own site, Google Fonts, and, when the service has a key, PostHog.
 * A script from anywhere else is refused, and no other site may frame the app.
 * Inline styles are allowed: React's `style` attributes and the prototype's
 * stylesheet need them; inline scripts are not.
 */
export function contentSecurityPolicy(analytics: PublicConfig["analytics"] | undefined): string {
  const posthog = analytics ? [...new Set([analytics.host, posthogAssetsHost(analytics.host)])] : [];
  const scripts = analytics ? [posthogAssetsHost(analytics.host)] : [];
  return [
    "default-src 'self'",
    `script-src ${["'self'", ...scripts].join(" ")}`,
    `connect-src ${["'self'", ...posthog].join(" ")}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");
}

/** Fastify's logger, writing what Cloud Logging reads: a JSON line with `severity` and `message`, and no host or process ID. */
function cloudLogging(stream: NodeJS.WritableStream, clock: Clock) {
  return {
    stream,
    level: "info",
    messageKey: "message",
    base: undefined,
    timestamp: () => `,"time":"${clock.now().toISOString()}"`,
    formatters: { level: (label: string) => ({ severity: label.toUpperCase() }) },
  };
}

/** The header the browser uses to say which test account it is acting as, while there is no sign-in (M0). */
const TEST_USER_HEADER = "x-steelman-test-user";

/** Strict-Transport-Security on an https site: one year, the max-age GitHub and accounts.google.com send, without includeSubDomains or preload (M3d-29). */
const STRICT_TRANSPORT = "max-age=31536000";

const STATUS_FOR: Record<RefusalReason, number> = {
  signed_out: 401,
  no_access: 403,
  not_allowed: 403,
  test_users_off: 403,
  not_author: 403,
  board_closed: 409,
  argument_deleted: 409,
  not_same_option: 409,
  only_wording: 409,
  combined_since: 409,
  cant_undo: 409,
  option_deleted: 409,
  not_agreed: 409,
  option_not_empty: 409,
  too_few_options: 409,
  too_many_options: 409,
  option_name_taken: 409,
  version_deleted: 409,
  revision_changed: 409,
  needs_evidence: 409,
  not_ai_draft: 409,
  id_taken: 409,
  needs_username: 403,
  wrong_origin: 403,
  too_many: 429,
  already_member: 409,
  not_a_thread: 409,
  not_same_thread: 409,
  thread_resolved: 409,
  thread_deleted: 409,
  own_comment: 403,
  comment_deleted: 409,
  owner_keeps_role: 409,
  no_space: 409,
  // A refusal for the person's role, as not_allowed is, and not 409, which the sheet reads as having left the space.
  space_admins_post: 403,
  // The Owner owns 3 public spaces already (M3d-20): a conflict with what is there, as too_many_options is.
  too_many_public_spaces: 409,
};

/** The unsubscribe link's routes (M3e-5): the one-click POST, and the page's question about what a link is for. */
const UNSUBSCRIBE_PATH = "/api/unsubscribe";
const UNSUBSCRIBE_CHECK_PATH = "/api/unsubscribe/check";

/** The most bytes a request to sign-in's routes may send. */
const SIGN_IN_BODY_MOST = 16 * 1024;

/** Requests that only read. Anything else is a write, and must come from our own site. */
const READS = new Set(["GET", "HEAD", "OPTIONS"]);

declare module "fastify" {
  interface FastifyRequest {
    /** The account acting, or null when signed out. */
    person: string | null;
  }
  interface FastifyContextConfig {
    /** The rate limit a signed-in person's request to this route counts against (architecture §7). */
    limit?: LimitName;
  }
}

/**
 * Builds the Steelman service without starting it, so tests can call its
 * routes directly and main.ts can listen on a port.
 */
export function buildApp({ clock, ids, database, mode = "production", signIn: signInDependencies, analytics, webDirectory, logs, behindProxy = false, limits = LIMITS, sendEvent, jobs, payments }: AppDependencies): FastifyInstance {
  // Fastify's own per-request lines are off (they hold the address and the IP); ours are below.
  const app = Fastify({ logger: logs ? cloudLogging(logs, clock) : false, logController: new LogController({ disableRequestLogging: true }) });
  if (logs) {
    // One line per request: its route (the pattern, so no board or version ID: a board's link is what lets
    // people in), how it ended, how long it took. Never the address itself, a query string, or a body, which can
    // hold an email or a sign-in token: logs aren't reached by account deletion (architecture §6).
    const routeOf = (request: FastifyRequest) => request.routeOptions.url ?? "unmatched";
    app.addHook("onResponse", async (request, reply) => {
      request.log.info({ method: request.method, route: routeOf(request), status: reply.statusCode, durationMs: Math.round(reply.elapsedTime) }, "request");
    });
  }
  // A failure is logged with its stack as the message, which is how Error Reporting groups them, and nothing
  // else of the error: a database error's details can quote a value, such as an email. For the same reason the
  // answer says only that it failed (SECURITY.md). Anything under 500 is the caller's mistake, and Fastify's own answer.
  app.setErrorHandler(async (error: FastifyError, request, reply) => {
    if ((error.statusCode ?? 500) < 500) return reply.send(error);
    if (logs) request.log.error({ method: request.method, route: request.routeOptions.url ?? "unmatched" }, error.stack ?? String(error));
    return reply.code(500).send({ reason: "server_error" });
  });
  // A zero byte, in the address or in anything sent, is refused here: Postgres can't store one in text, and
  // would answer with an error of its own.
  app.addHook("preHandler", async (request, reply) => {
    if (request.url.includes("%00") || request.url.includes("\u0000") || holdsZeroByte(request.body)) return reply.code(400).send({ reason: "invalid" });
  });
  const policy = contentSecurityPolicy(analytics);
  const saved = createEvents(analytics, sendEvent);
  // What AI can be started here (K-04). Without a queue there is nothing to run a job, so none can. With one, checks and
  // drafts both can, in production too: record 007 names the model of each. The routes that start a check or a draft ask
  // this, and so does what the page is told, so a control never shows where its start would be refused as not there.
  const aiStarts: AiStarts | null = jobs ? { checks: true, drafts: true } : null;
  // The test job runs a fake model that a person would pay for, so production never starts one. The job list says so.
  const canTest = jobs !== undefined && jobs.environment !== "production";
  // When the site's address is https, every answer tells the browser to use https here for a year, so a later
  // visit typed as http:// never leaves the browser unencrypted (M-07, F20, M3d-29). A local run on http
  // sends none. It leaves out includeSubDomains and preload, because both are hard to undo and the other names
  // under the domain haven't been checked. The address is the one sign-in uses, the same test as its Secure cookies.
  const strictTransport = signInDependencies?.origin.startsWith("https://") ?? false;
  app.addHook("onSend", async (_request, reply) => {
    reply.header("content-security-policy", policy);
    reply.header("x-content-type-options", "nosniff");
    if (strictTransport) reply.header("strict-transport-security", STRICT_TRANSPORT);
  });

  app.get("/api/health", () => ({ status: "ok", time: clock.now().toISOString() }));

  // What the web app needs to know before it draws anything. The PostHog key is public (it can only send events),
  // but it comes from the service's settings so one build of the web app runs anywhere, with analytics or without.
  // The same goes for AI (K-04, Dec 17): the page shows AI's controls only where the routes below would take a start.
  app.get("/api/config", (): PublicConfig => ({ analytics: analytics ?? null, ...(aiStarts ? { ai: aiStarts } : {}) }));

  if (webDirectory) serveWebApp(app, webDirectory, signInDependencies?.origin);

  if (!database) return app;
  const db = database;
  const services = { db, clock };
  const testUsersOn = mode === "development" || mode === "test";
  app.addHook("onClose", () => db.destroy());

  const signIn = signInDependencies && createSignIn({ ...signInDependencies, db, clock, ids });

  // Who is asking: the test-user switch (development and tests only), or the
  // session cookie. Sign-in's own routes answer that for themselves.
  app.decorateRequest("person", null);
  app.addHook("preHandler", async (request, reply) => {
    if (request.url.startsWith("/api/auth/")) return;
    // Stripe's webhook names no person: it carries no session, and its signature, not its origin, says who sent it.
    if (request.routeOptions.url === STRIPE_WEBHOOK_PATH) return;
    // Nor does unsubscribing (M3e-5): a mail provider sends no cookie and no Origin, and the link says who.
    if (request.routeOptions.url === UNSUBSCRIBE_PATH || request.routeOptions.url === UNSUBSCRIBE_CHECK_PATH) return;
    const named = request.headers[TEST_USER_HEADER];
    if (named !== undefined) {
      if (!testUsersOn) return reply.code(403).send({ status: "refused", reason: "test_users_off" });
      // A suspended account is signed out here too (J-06), as it is with a session.
      const account = typeof named === "string" ? await db.selectFrom("account").select("id").where("id", "=", named).where("suspended_at", "is", null).executeTakeFirst() : undefined;
      request.person = account?.id ?? null;
      return;
    }
    if (!signIn) return;
    const person = await signIn.personFor(headersOf(request.headers));
    if (!person) return;
    if (!READS.has(request.method)) {
      // A browser sends the cookie with a request from any site; only our own site may write with it (architecture §7).
      if (request.headers.origin !== signInDependencies.origin) return reply.code(403).send({ status: "refused", reason: "wrong_origin" });
      if (person.username === null) return reply.code(403).send({ status: "refused", reason: "needs_username" });
    }
    request.person = person.id;
  });

  // Rate limits (M2-6, architecture §7): a signed-in person's request to a route that names a limit counts
  // against it; over it, nothing is done. It's counted on arriving, so requests sent together can't all slip
  // under, and given back if it saved nothing (invalid, or refused). A signed-out request is refused by the
  // route itself, uncounted.
  const limiter = createLimiter(clock, limits);
  app.addHook("preHandler", async (request, reply) => {
    const limit = request.routeOptions.config.limit;
    if (!limit || request.person === null) return;
    const wait = limiter.take(limit, request.person);
    if (wait !== null) return reply.code(429).header("retry-after", String(wait)).send({ status: "refused", reason: "too_many", retryAfter: wait });
    counted.add(request);
  });
  const counted = new WeakSet<FastifyRequest>();
  app.addHook("onResponse", async (request, reply) => {
    const limit = request.routeOptions.config.limit;
    if (limit && request.person !== null && counted.has(request) && reply.statusCode !== 200) limiter.giveBack(limit, request.person);
  });

  if (signIn) {
    app.route({
      method: ["GET", "POST"],
      url: "/api/auth/*",
      // A sign-in request is an address, a code, a username, or where to go next. The default, a megabyte, only
      // gives a stranger room to send something slow to handle (SECURITY.md).
      bodyLimit: SIGN_IN_BODY_MOST,
      async handler(request, reply) {
        const url = new URL(request.url, signInDependencies.origin);
        const route = `${request.method} ${url.pathname.slice("/api/auth".length)}`;
        if (!SIGN_IN_ROUTES.has(route)) return reply.code(404).send({ reason: "not_found" });
        // Codes to any address from one network address (architecture §7), for signing in and for a new email;
        // the per-address limit is sign-in's own.
        if (route === "POST /email-otp/send-verification-otp" || route === "POST /email-otp/request-email-change") {
          const wait = limiter.take("signInCode", callerNetwork(request, behindProxy));
          if (wait !== null) {
            return reply.code(429).header("retry-after", String(wait)).send({ code: "TOO_MANY_REQUESTS", message: tooManyMessage(wait), retryAfter: wait });
          }
        }
        // A session that outlived a suspension ends here before any route that reads a session, so Better Auth
        // answers as signed out: the web shows the person as signed out, and no username, code, or new email goes
        // through (J-06, M3d-42).
        if (SESSION_ROUTES.has(route)) await signIn.personFor(headersOf(request.headers));
        const response = await signIn.handle(
          new Request(url, {
            method: request.method,
            headers: headersOf(request.headers),
            ...(request.method === "GET" ? {} : { body: JSON.stringify(request.body ?? {}) }),
          }),
        );
        reply.code(response.status);
        response.headers.forEach((value, name) => {
          if (name !== "set-cookie") reply.header(name, value);
        });
        const cookies = response.headers.getSetCookie();
        if (cookies.length > 0) reply.header("set-cookie", cookies);
        return reply.send(await response.text());
      },
    });
  }

  if (testUsersOn) {
    app.get("/api/test-users", async () => ({
      users: await db.selectFrom("account").select(["id", "username"]).where("deleted_at", "is", null).orderBy("username").execute(),
    }));
  }

  // Your account (M-07): who you are, Download your data, and Delete account.
  app.get("/api/account", async (request, reply) => {
    const summary = request.person === null ? null : await accountSummary(db, request.person);
    return summary ?? reply.code(401).send({ status: "refused", reason: "signed_out" });
  });

  // Email notification choices (L-07, M3e-5), apart from GET /api/account, whose answer stays as it is. Not counted, as Share's settings aren't.
  app.get("/api/account/notifications", async (request, reply) => {
    const choice = request.person === null ? null : await emailNotifications(db, request.person);
    return choice ?? reply.code(401).send({ status: "refused", reason: "signed_out" });
  });
  app.put("/api/account/notifications", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const body = emailNotificationsInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid" });
    const choice = await setEmailNotifications(db, clock, request.person, body.data);
    return choice ?? reply.code(401).send({ status: "refused", reason: "signed_out" });
  });

  // The unsubscribe link (M3e-5): only with sign-in's settings, whose secret seals it. Elsewhere both routes are 404.
  if (signInDependencies) {
    const secret = signInDependencies.secret;
    void app.register(async (scope) => {
      // The one-click form body mail providers send (RFC 8058), read by Fastify's own parser on these routes alone.
      scope.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 4096 }, (_request, body, done) => {
        done(null, Object.fromEntries(new URLSearchParams(String(body))));
      });
      // What the page shows before anything changes: what the link is for, or null. Mail scanners open links, so reading changes nothing.
      scope.post(UNSUBSCRIBE_CHECK_PATH, async (request) => {
        const opened = openUnsubscribe(secret, (request.body as { token?: unknown } | undefined)?.token);
        const live = opened && (await emailNotifications(db, opened.account));
        return { kind: live ? opened.kind : null };
      });
      // Turns that one email off. The link comes in the address from a mail provider, or in the body from the page. A
      // good link and a bad one get the same blank answer, so the route says nothing about either.
      scope.post<{ Querystring: { token?: string } }>(UNSUBSCRIBE_PATH, async (request, reply) => {
        const opened = openUnsubscribe(secret, request.query.token ?? (request.body as { token?: unknown } | undefined)?.token);
        if (opened) await stopEmails(db, opened.account, opened.kind);
        return reply.code(200).send("");
      });
    });
  }

  app.get("/api/account/data", async (request, reply) => {
    const data = request.person === null ? null : await exportData(db, clock, request.person);
    if (!data) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    return reply.header("content-disposition", 'attachment; filename="steelman-data.json"').send(data);
  });

  // Your statistics (L-09, M3d-14): counts of what you wrote, for you alone. Reading isn't counted (architecture §7).
  app.get("/api/account/statistics", async (request, reply) => {
    const statistics = request.person === null ? null : await accountStatistics(db, request.person);
    return statistics ?? reply.code(401).send({ status: "refused", reason: "signed_out" });
  });

  // Profiles (L-03, M3d-16): what someone wrote, from the boards where you have a role (profiles.ts). Any signed-in
  // account may open anyone's. Reading isn't counted (architecture §7), and the request log names only the route.
  app.get<{ Params: { username: string } }>("/api/people/:username", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    if (!PROFILE_NAME.test(request.params.username)) return reply.code(404).send({ reason: "not_found" });
    const profile = await readProfile(db, clock, request.person, request.params.username);
    if (profile === "signed_out") return reply.code(401).send({ status: "refused", reason: "signed_out" });
    return profile ?? reply.code(404).send({ reason: "not_found" });
  });

  // The tour (L-02): whether this account has been shown it, and, when the board shows it, saying so.
  app.get("/api/account/tour", async (request, reply) => {
    const seen = request.person === null ? null : await tourSeen(db, request.person);
    return seen === null ? reply.code(401).send({ status: "refused", reason: "signed_out" }) : { seen };
  });

  app.put("/api/account/tour", async (request, reply) => {
    if (request.person === null || !(await markTourSeen(db, clock, request.person))) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    return { status: "done" };
  });

  // Your own AI switch, read for the account page (K-04, M4b-2). The request names no account: it is always the asker's.
  app.get("/api/account/ai", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    return (await readOwnAi(db, request.person)) ?? reply.code(401).send({ status: "refused", reason: "signed_out" });
  });

  // Your credits (K-04, M4b-4): the balance and your ledger rows, newest first, 50 at a time; `before` names the last
  // row read, and the next page starts below it. The request names no account: it is always the asker's.
  app.get<{ Querystring: { before?: string } }>("/api/account/credits", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const before = request.query.before ?? null;
    if (before !== null && !/^[1-9][0-9]{0,17}$/.test(before)) return reply.code(400).send({ reason: "invalid" });
    return (await readOwnCredits(db, request.person, before)) ?? reply.code(401).send({ status: "refused", reason: "signed_out" });
  });

  // Your AI jobs (K-02, K-04, M4c-5; plans/ai-buildout.md §4, "Progress has its own endpoint"): those queued or
  // running and your last 10 that ended, after the sweep, with whether the test job can be started here, its price,
  // your balance, and the service's time. The request names no account: it is always the asker's.
  app.get("/api/account/jobs", async (request, reply) => {
    const person = request.person;
    if (person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const list = jobs ? await jobsOf(services, person) : { running: [], ended: [] };
    // Whether credits can be bought here (M4d-7), so a short-credits hint can say where to buy more. Each price is the
    // kind's price now in the price table (M4j-5), so a button's face and the lock's sentence say what a start charges.
    const now = clock.now();
    const prices = await currentPrices(db, now);
    const drafts = aiStarts?.drafts ?? false;
    // The raises waiting to take effect (M4j-7), for the kinds whose price this list carries, so a hint can say each one.
    const offered = (kind: string) => kind === "check" || (drafts && kind !== "test");
    const paused = Object.values(prices)
      .filter((price) => price.paused)
      .map((price) => price.kind);
    // A kind that is switched off announces no rise (the second reader's finding), nor does a raise the band holds at
    // the price now.
    const priceChanges = (await waitingRaises(db, now))
      .filter((raise) => offered(raise.kind) && !prices[raise.kind].paused && raise.credits > prices[raise.kind].credits)
      .map((raise) => ({ kind: raise.kind, credits: raise.credits, from: raise.from.toISOString() }));
    return {
      ...list,
      canTest,
      testPrice: prices.test.credits,
      balance: await balanceOf(db, person),
      now: now.toISOString(),
      canBuy: payments !== undefined,
      checkPrice: prices.check.credits,
      ...(drafts
        ? {
            draftPrices: { wording_draft: prices.wording_draft.credits, argument_draft: prices.argument_draft.credits },
            sketchPrices: { wording_sketch: prices.wording_sketch.credits, argument_sketch: prices.argument_sketch.credits },
          }
        : {}),
      ...(priceChanges.length > 0 ? { priceChanges } : {}),
      // The kinds switched off because they lose money (M4j-8), whose buttons aren't drawn. Left out with none.
      ...(paused.length > 0 ? { paused } : {}),
    } satisfies AccountJobs;
  });

  // Stop (K-02, M4c-5): one of your own jobs. Another person's job, or one that doesn't exist, isn't there.
  app.post<{ Params: { job: string } }>("/api/account/jobs/:job/stop", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const stopped = await stopJob(services, request.params.job, request.person);
    if (stopped.status === "not_found") return reply.code(404).send({ reason: "not_found" });
    return stopped satisfies StopJobAnswer;
  });

  // The test job (K-02, K-04, M4c-5): a job with the fake model's steps, outside production only, whoever may vote.
  // In production, and without a queue, the route isn't there. Each refusal carries its reason and its numbers.
  app.post<{ Params: { board: string } }>("/api/boards/:board/test-jobs", async (request, reply) => {
    if (!jobs || !canTest) return reply.code(404).send({ reason: "not_found" });
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    return jobStartReply(reply, await jobs.startAndQueue({ kind: "test", board: request.params.board, person: request.person }));
  });

  // Asking AI to check a wording (K-02, K-04, M4e-6): of the revision the reader saw, by whoever may check, for its
  // price. Without a queue there is nothing to run it, so the route isn't there. Each refusal carries its reason and
  // its numbers (jobStartReply); an old revision answers revision_changed, so the browser refreshes.
  app.post<{ Params: { board: string; version: string } }>("/api/boards/:board/versions/:version/checks", async (request, reply) => {
    if (!jobs || !aiStarts?.checks) return reply.code(404).send({ reason: "not_found" });
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const { board, version } = request.params;
    if (!boardIdInput.safeParse(board).success || !itemIdInput.safeParse(version).success) return reply.code(404).send({ reason: "not_found" });
    const body = checkInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    // The job records the version of the check's prompt and model it was started for, which the gateway checks (M4e-4).
    return jobStartReply(reply, await jobs.startAndQueue({ kind: "check", board, person: request.person, revision: { version, rev: body.data.rev }, promptVersion: CHECK.promptVersion, credits: body.data.credits }));
  });

  // Asking AI for a clearer wording of a row (K-03, K-04, M4f-1): by whoever may add a wording, with an optional note
  // for AI. Without a queue there is nothing to run it, so the route isn't there. Each refusal carries its reason and
  // its numbers (jobStartReply).
  app.post<{ Params: { board: string; argument: string } }>("/api/boards/:board/arguments/:argument/drafts", async (request, reply) => {
    if (!jobs || !aiStarts?.drafts) return reply.code(404).send({ reason: "not_found" });
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const { board, argument } = request.params;
    if (!boardIdInput.safeParse(board).success || !itemIdInput.safeParse(argument).success) return reply.code(404).send({ reason: "not_found" });
    const body = draftInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    // The job records its kind's prompt version, which the drafts' OpenRouter gateway checks (M4f-3). Research false
    // asks for the 1-credit draft without sources (M4g-7).
    const kind = body.data.research ? "wording_draft" : "wording_sketch";
    return jobStartReply(reply, await jobs.startAndQueue({ kind, board, person: request.person, argument, focus: body.data.focus, promptVersion: draftPromptVersion(kind), credits: body.data.credits }));
  });

  // Asking AI for a new argument at the bottom of a side (K-03, K-04, M4g-1): as a row's draft, by whoever may add, with
  // an optional note that steers AI's search. As with a row's draft, the route isn't there without a queue.
  app.post<{ Params: { board: string; option: string } }>("/api/boards/:board/options/:option/drafts", async (request, reply) => {
    if (!jobs || !aiStarts?.drafts) return reply.code(404).send({ reason: "not_found" });
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const { board, option } = request.params;
    if (!boardIdInput.safeParse(board).success || !itemIdInput.safeParse(option).success) return reply.code(404).send({ reason: "not_found" });
    const body = draftInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    const kind = body.data.research ? "argument_draft" : "argument_sketch";
    return jobStartReply(reply, await jobs.startAndQueue({ kind, board, person: request.person, option, focus: body.data.focus, promptVersion: draftPromptVersion(kind), credits: body.data.credits }));
  });

  // Your purchases of credits (K-04, M4d-3): whether buying is on here, the packs, and your own purchases, newest first.
  // The request names no account: it is always the asker's.
  app.get("/api/account/purchases", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    // The person's own refunds left unanswered are finished first (M4d-6), so the list shows where they stand. A
    // failure here is logged and the list is still answered.
    if (payments) {
      try {
        await finishUnansweredRefunds(services, payments, { person: request.person });
      } catch (error) {
        request.log.warn(
          { event: "credit_refund_finish_failed", route: request.routeOptions.url, error: error instanceof Error ? error.message : String(error) },
          "Steelman couldn't finish this person's refunds left unanswered, and tries again when they next open their purchases.",
        );
      }
      // A purchase still started a minute later is asked about at Stripe, in case its webhook was lost (recover.ts).
      try {
        await finishStartedPurchases({ db, clock, ids }, payments, { person: request.person });
      } catch (error) {
        request.log.warn(
          { event: "credit_purchase_finish_failed", route: request.routeOptions.url, error: error instanceof Error ? error.message : String(error) },
          "Steelman couldn't ask Stripe about this person's started purchases, and tries again when they next open their purchases.",
        );
      }
    }
    return { canBuy: payments !== undefined, packs: payments ? packsOnSale() : [], purchases: await purchasesOf(services, request.person) } satisfies AccountPurchases;
  });

  // Buying a pack (K-04, M4d-3): the purchase is written as started, and the answer is the address of Stripe's page.
  // Without Stripe's settings the route isn't there. Stripe failing is 502, as a gateway that failed is; the purchase
  // stays started, with no credits. The hourly limit is counted in Postgres (payments/purchases.ts) and answered as
  // the AI job's is.
  app.post("/api/account/purchases", async (request, reply) => {
    if (!payments) return reply.code(404).send({ reason: "not_found" });
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const body = purchaseInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    const result = await startPurchase({ db, clock, ids }, payments, { person: request.person, pack: body.data.pack });
    switch (result.status) {
      case "started":
        return { status: "started", purchase: result.purchase, url: result.url } satisfies StartPurchaseAnswer;
      case "failed":
        // Stripe's reason goes to the log, which names only the route, and not to the browser.
        request.log.warn({ event: "stripe_checkout_failed", route: request.routeOptions.url, stripe: result.reason }, "Stripe didn't make a Checkout page, so the purchase stays started with no credits.");
        return reply.code(502).send({ status: "failed", reason: "stripe_failed", purchase: result.purchase } satisfies StartPurchaseAnswer);
      case "refused":
        if (result.reason === "signed_out") return reply.code(401).send({ status: "refused", reason: "signed_out" });
        if (result.reason === "unknown_pack") return reply.code(400).send({ status: "refused", reason: "unknown_pack" } satisfies StartPurchaseAnswer);
        return reply.code(429).send({ status: "refused", reason: "hourly_limit", limit: result.limit } satisfies StartPurchaseAnswer);
    }
  });

  // Refunding what is unused of one of your own purchases (K-04, M4d-6; payments/refunds.ts), within 14 days of its
  // payment. Without Stripe's settings the route isn't there. Another person's purchase answers as one that doesn't
  // exist. A refusal that follows from how the purchase stands is 409, as AI off and too few credits are (M4c-5); the
  // hourly limit and the 30-day limit are 429, as the purchases' is. Stripe failing is 502, as starting a purchase is: Stripe's refusal with
  // the credits already back, or no answer, with the refund finished later.
  app.post<{ Params: { purchase: string } }>("/api/account/purchases/:purchase/refund", async (request, reply) => {
    if (!payments) return reply.code(404).send({ reason: "not_found" });
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const result = await refundPurchase({ db, clock, ids }, payments, { person: request.person, purchase: request.params.purchase });
    switch (result.status) {
      case "refunded":
        return { status: "refunded", credits: result.credits, cents: result.cents } satisfies RefundPurchaseAnswer;
      case "failed":
        // Which refund it was goes to the log, which names only the route, and not to the browser.
        request.log.warn(
          { event: "credit_refund_not_sent", route: request.routeOptions.url, refund: result.refund, reason: result.reason },
          "Stripe refused or didn't answer a refund that a person asked for, and the reason says which.",
        );
        return reply.code(502).send({ status: "failed", reason: result.reason, credits: result.credits } satisfies RefundPurchaseAnswer);
      case "refused":
        switch (result.reason) {
          case "signed_out":
            return reply.code(401).send({ status: "refused", reason: "signed_out" });
          case "not_found":
            return reply.code(404).send({ reason: "not_found" });
          case "hourly_limit":
          case "monthly_limit":
            return reply.code(429).send({ status: "refused", reason: result.reason, limit: result.limit } satisfies RefundPurchaseAnswer);
          default:
            return reply.code(409).send({ status: "refused", reason: result.reason } satisfies RefundPurchaseAnswer);
        }
    }
  });

  // Stripe's webhook (K-04, M4d-4; payments/webhook.ts): only when buying is on. It reads the body's exact bytes,
  // which the signature covers, so it has its own body reader inside its own plugin, and every other route still
  // parses JSON as before. It reads no session and no cookie, the origin check never reaches it (above), and it
  // counts against no person's rate limit. A database that fails answers 503, so Stripe sends the event again.
  if (payments) {
    const webhook = { db, clock, ids, stripe: payments.stripe, alert: payments.alerts ?? printWebhookAlert, ...(payments.refundAlerts ? { refundAlert: payments.refundAlerts } : {}) };
    app.register(async (scope) => {
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: WEBHOOK_BODY_MOST }, (_request, body, done) => done(null, body));
      scope.post(STRIPE_WEBHOOK_PATH, { bodyLimit: WEBHOOK_BODY_MOST }, async (request, reply) => {
        const signature = request.headers["stripe-signature"];
        const body = request.body instanceof Uint8Array ? request.body : new Uint8Array();
        try {
          const answer = await receiveStripeEvent(webhook, { body, signature: typeof signature === "string" ? signature : undefined });
          if (answer.status === 400) return reply.code(400).send({ reason: "bad_signature" });
          if (answer.status === 503) {
            request.log.warn({ event: "stripe_webhook_later", route: STRIPE_WEBHOOK_PATH, reason: answer.reason }, "Steelman asked Stripe to send a webhook event again later.");
            return reply.code(503).send({ reason: "try_again" });
          }
          return { received: true };
        } catch (error) {
          // Logged as the error handler logs a failure: its stack, and nothing else of it.
          // Its event name is for an alert (infra: ai_log alerts), since a payment waits while this fails.
          if (logs) request.log.error({ event: "stripe_webhook_failed", method: request.method, route: STRIPE_WEBHOOK_PATH }, error instanceof Error ? (error.stack ?? String(error)) : String(error));
          return reply.code(503).send({ reason: "try_again" });
        }
      });
    });
  }

  // Your own AI switch (K-04, M4b-1). The request names no account: it is always the asker's.
  app.put("/api/account/ai", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const body = aiSwitchInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    const outcome = await setOwnAi(services, request.person, body.data.on);
    if (outcome === "signed_out") return reply.code(401).send({ status: "refused", reason: "signed_out" });
    return { status: outcome };
  });

  // Changing your username (L-04, M3d-15): the old one is held for 30 days, and a name changes once in 30 days
  // (username.ts). A cookie write from another site, or an account with no name yet, is refused before this.
  app.put("/api/account/username", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const body = usernameChangeInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    const outcome = await changeUsername(db, clock, request.person, body.data.username);
    if (outcome.status !== "refused") return outcome;
    const status = { signed_out: 401, invalid: 400, reserved: 400, taken: 409, too_soon: 409 }[outcome.reason];
    return reply.code(status).send(outcome);
  });

  app.post("/api/account/delete", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const body = deleteAccountInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    const outcome = await deleteAccount(db, clock, request.person, body.data.username);
    if (outcome === "wrong_username") return reply.code(400).send({ status: "refused", reason: "wrong_username" });
    if (outcome === "not_found") return reply.code(401).send({ status: "refused", reason: "signed_out" });
    return { status: "done" };
  });

  // The list (E-03): the boards you're a member of, most recently changed first.
  app.get("/api/boards", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    return listBoards(db, clock, request.person);
  });

  // A new board (F-01). Anyone signed in may make one; they become its Owner. It may start in a space they're in (M3d-19).
  app.post("/api/boards", { config: { limit: "board" } }, async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const body = newBoardInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    try {
      return { status: "done", board: await createBoard(db, clock, ids, request.person, body.data) };
    } catch (error) {
      // A space the person isn't in answers as one that doesn't exist does (G-05, M3d-19).
      if (error instanceof NoSpace) return reply.code(STATUS_FOR.no_space).send({ status: "refused", reason: "no_space" });
      // A Member naming a public space, where only its Admins and Owner start a board (M3d-34).
      if (error instanceof SpaceAdminsPost) return reply.code(STATUS_FOR.space_admins_post).send({ status: "refused", reason: "space_admins_post" });
      throw error;
    }
  });

  // Spaces (G-03, G-04, G-07, M3d-17, M3d-20; spaces.ts). Anyone signed in makes one, limited as making boards is, with
  // the same count. Only members learn that a private space exists: every read and write by anyone else answers 404, as
  // an unknown, deleted, or malformed space does. Anyone signed in finds a public space, reads its name, about text,
  // canvas, and member count, and joins it, unless an Admin removed them, who is answered as if it were private. Signed
  // out is told to sign in first, as on every route.
  app.get("/api/spaces", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    return { spaces: await listSpaces(db, request.person) };
  });

  app.post("/api/spaces", { config: { limit: "board" } }, async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const body = newSpaceInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await createSpace(services, request.person, body.data));
  });

  // Find spaces (M3d-20): public spaces you aren't in, most members first, at most PUBLIC_SPACES.found. A path of its
  // own, which Fastify matches before /api/spaces/:space; no space's ID is six characters long.
  app.get("/api/spaces/public", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    return { spaces: await findSpaces(db, request.person) };
  });

  app.get<{ Params: { space: string } }>("/api/spaces/:space", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    return (await readSpace(db, request.person, request.params.space)) ?? reply.code(404).send({ reason: "not_found" });
  });

  // Renaming, the about text, and the canvas: an Admin's or the Owner's, counted as renaming a board's question is.
  app.put<{ Params: { space: string } }>("/api/spaces/:space", { config: { limit: "writing" } }, async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const body = spaceSettingsInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await updateSpaceSettings(services, request.params.space, request.person, body.data));
  });

  // Who can find the space, private or public: the Owner's, as General access is a board Owner's, and not counted, as
  // Share isn't.
  app.put<{ Params: { space: string } }>("/api/spaces/:space/visibility", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const body = spaceVisibilityInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setSpaceVisibility(services, request.params.space, request.person, body.data.visibility));
  });

  // The space's AI switches, read for its settings page (K-04, M4b-2): by its Owner and Admins, who may change them.
  // A Member refused it already knows the space is there, so they're told not allowed, not 404.
  app.get<{ Params: { space: string } }>("/api/spaces/:space/ai", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const switches = await readSpaceAi(db, request.person, request.params.space);
    if (switches === "not_allowed") return reply.code(STATUS_FOR.not_allowed).send({ status: "refused", reason: "not_allowed" });
    return switches ?? reply.code(404).send({ reason: "not_found" });
  });

  // The space's AI switch and the features it allows (K-04, M4b-1): an Admin's or the Owner's, as its settings are.
  app.put<{ Params: { space: string } }>("/api/spaces/:space/ai", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const body = spaceAiInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setSpaceAi(services, request.params.space, request.person, body.data));
  });

  // What Make public's question counts (M3d-20): the Owner's alone. An Admin or a Member is refused; anyone else isn't told the space is there.
  app.get<{ Params: { space: string } }>("/api/spaces/:space/visibility", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const counts = await readMakePublicCounts(db, request.person, request.params.space);
    if (counts === "not_allowed") return reply.code(STATUS_FOR.not_allowed).send({ status: "refused", reason: "not_allowed" });
    return counts ?? reply.code(404).send({ reason: "not_found" });
  });

  // Join a public space (M3d-20): uncounted, as leaving is, and a write, so the Origin check covers it.
  app.post<{ Params: { space: string } }>("/api/spaces/:space/join", async (request, reply) => answer(reply, await joinSpace(services, request.params.space, request.person)));

  // The member list: every member's in a private space, and only the Admins' and the Owner's in a public one (M3d-20).
  // A Member refused it already knows the space is there, so they're told not allowed, not 404.
  app.get<{ Params: { space: string } }>("/api/spaces/:space/people", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const people = await listSpacePeople(db, request.person, request.params.space);
    if (people === "not_allowed") return reply.code(STATUS_FOR.not_allowed).send({ status: "refused", reason: "not_allowed" });
    return people ? { people } : reply.code(404).send({ reason: "not_found" });
  });

  // Inviting by username: counted with board invitations, whatever the answer, and never given back, as the board
  // route counts them (architecture §7), so a space can't be used to try usernames either.
  app.post<{ Params: { space: string } }>("/api/spaces/:space/invites", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const wait = limiter.take("invite", request.person);
    if (wait !== null) return reply.code(429).header("retry-after", String(wait)).send({ status: "refused", reason: "too_many", retryAfter: wait });
    const body = spaceInviteInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await inviteToSpace(services, request.params.space, request.person, body.data.username, body.data.role));
  });

  app.put<{ Params: { space: string; account: string } }>("/api/spaces/:space/people/:account", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const body = spaceRoleInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setSpaceRole(services, request.params.space, request.person, request.params.account, body.data.role));
  });

  // Removing a member, or, naming yourself, leaving.
  app.delete<{ Params: { space: string; account: string } }>("/api/spaces/:space/people/:account", async (request, reply) =>
    answer(reply, await removeFromSpace(services, request.params.space, request.person, request.params.account)),
  );

  /**
   * Emails a new invitation (M3e-3, H-01), inside the request after it was saved, and awaited, as a sign-in code is.
   * Without a sender (the test-user mode), over either limit (email-limits.ts), or when the sender refuses, it answers
   * that the email wasn't sent, and the invitation stays. Nothing it logs holds the address.
   */
  async function emailInvitation(boardId: string, person: string, address: string, role: Exclude<Role, "owner">): Promise<"sent" | "not_sent"> {
    if (!signInDependencies) return "not_sent";
    const board = await db.selectFrom("board").select("question").where("id", "=", boardId).executeTakeFirst();
    const inviter = await db.selectFrom("account").select("username").where("id", "=", person).executeTakeFirst();
    if (!board || !inviter?.username) return "not_sent";
    if ((await takeInviteEmail(db, clock, address)) !== "ok") return "not_sent";
    try {
      await signInDependencies.email.sendInvite(address, { inviter: inviter.username, question: board.question, role, link: `${signInDependencies.origin}/b/${boardId}` });
      return "sent";
    } catch {
      console.error("invite error: the invitation email wasn't sent");
      return "not_sent";
    }
  }

  /**
   * Lets a reader in and returns their role, or answers why not and returns
   * null. Someone getting in by the link for the first time is recorded as a
   * member (Q7).
   */
  async function letIn(boardId: string, person: string | null, reply: FastifyReply): Promise<Role | null> {
    // An ID that isn't the shape of one names no board, and isn't worth asking the database about.
    const board = boardIdInput.safeParse(boardId).success
      ? await db.selectFrom("board").select(["closed_at", "closes_at"]).where("id", "=", boardId).where("deleted_at", "is", null).executeTakeFirst()
      : undefined;
    if (!board) {
      // Someone who could open it is told that it was deleted (I-08). To anyone else it isn't there. Both are 404, which
      // a page from before this reads as missing.
      void reply.code(404).send({ reason: boardIdInput.safeParse(boardId).success && (await deletedFor(db, clock, boardId, person)) ? "deleted" : "not_found" });
      return null;
    }
    // An invitation by email to this person's confirmed address becomes their membership as they open the board (M3e-2).
    if (person !== null) await takeUpInvite(db, clock, boardId, person);
    const entry = await entryTo(db, boardId, person);
    // Someone coming by the link is recorded as they open it, which checks the link again (joinByLink).
    const role = entry.joiningByLink ? await joinByLink(db, clock, boardId, person!) : entry.role;
    const reason = can(person, role, "read", { closed: closedSince({ closedAt: board.closed_at, closesAt: board.closes_at }, clock.now()) !== null });
    if (reason) {
      void reply.code(STATUS_FOR[reason]).send({ status: "refused", reason });
      return null;
    }
    return role;
  }

  app.get<{ Params: { board: string } }>("/api/boards/:board", async (request, reply) => {
    const role = await letIn(request.params.board, request.person, reply);
    if (!role) return reply;
    await publishOrderIfDue(db, clock, request.params.board);
    // One moment for the whole answer, so its board.closed and its closing can't disagree.
    const now = clock.now();
    // The board's space, named only to its members (M3d-18).
    const space = await spaceShownTo(db, request.params.board, request.person);
    // Whether AI is on here for this reader (K-04, M4b-1), worked out afresh, as on every poll. A space they aren't shown isn't named.
    // Its wordings carry their checks only while the checks are on for them (K-02, M4e-7).
    const ai = await boardAiFor(db, request.params.board, request.person, space !== null);
    const snapshot = await readSnapshot(db, request.params.board, request.person, moderates(role), now, ai?.checks ?? false);
    const access = await accessOf(db, request.params.board);
    const closing = await closingFor(db, now, request.params.board);
    // Told to the Owner alone, while no one can open the board through its space (M3d-40).
    const spaceClosed = await spaceClosedFor(db, request.params.board, role);
    return snapshot && access
      ? { ...snapshot, access, role, ...(closing ? { closing } : {}), ...(space ? { space } : {}), ...(spaceClosed ? { spaceClosed: true as const } : {}), ...(ai ? { ai } : {}) }
      : reply.code(404).send({ reason: "not_found" });
  });

  app.get<{ Params: { board: string } }>("/api/boards/:board/changes", async (request, reply) => {
    const query = changesQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ reason: "invalid", issues: query.error.issues });
    const role = await letIn(request.params.board, request.person, reply);
    if (!role) return reply;
    await publishOrderIfDue(db, clock, request.params.board);
    const space = await spaceShownTo(db, request.params.board, request.person);
    // On every answer, so a switch turned anywhere reaches an open browser on its next poll (K-04, M4b-1).
    const ai = await boardAiFor(db, request.params.board, request.person, space !== null);
    const changes = await readChanges(db, request.params.board, request.person, query.data.after, moderates(role), ai?.checks ?? false);
    const access = await accessOf(db, request.params.board);
    // On every answer while the board is closed or has a closing time, so a reader learns the time has passed
    // although nothing was written when it did (M3b-3).
    const closing = await closingFor(db, clock.now(), request.params.board);
    const spaceClosed = await spaceClosedFor(db, request.params.board, role);
    return changes && access
      ? { ...changes, access, role, ...(closing ? { closing } : {}), ...(space ? { space } : {}), ...(spaceClosed ? { spaceClosed: true as const } : {}), ...(ai ? { ai } : {}) }
      : reply.code(404).send({ reason: "not_found" });
  });

  // A wording's newest AI evidence check in full, for its panel (K-02, M4e-7): to anyone who may read the wording's
  // text, while AI and the space's checks are on for them. Not found otherwise, as for a wording with no check, and
  // to someone who may not read the board, so the route says nothing about it. Reading it records no one as a member:
  // the board's own route does that.
  app.get<{ Params: { board: string; version: string } }>("/api/boards/:board/versions/:version/check", async (request, reply) => {
    const { board: boardId, version } = request.params;
    const board =
      boardIdInput.safeParse(boardId).success && itemIdInput.safeParse(version).success
        ? await db.selectFrom("board").select(["closed_at", "closes_at"]).where("id", "=", boardId).where("deleted_at", "is", null).executeTakeFirst()
        : undefined;
    const { role } = board ? await entryTo(db, boardId, request.person) : { role: null };
    const readable = board && can(request.person, role, "read", { closed: closedSince({ closedAt: board.closed_at, closesAt: board.closes_at }, clock.now()) !== null }) === null;
    const space = readable ? await spaceShownTo(db, boardId, request.person) : null;
    const ai = readable ? await boardAiFor(db, boardId, request.person, space !== null) : undefined;
    const details = ai?.checks && role !== null ? await readCheckDetails(db, boardId, version, moderates(role)) : null;
    return details ?? reply.code(404).send({ reason: "not_found" });
  });

  app.put<{ Params: { board: string } }>("/api/boards/:board/access", async (request, reply) => {
    const body = accessInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setAccess(services, request.params.board, request.person, body.data));
  });

  // The Owner puts their board in a space they're in, or takes it out (G-05, M3d-18). Not counted, as Share isn't.
  app.put<{ Params: { board: string } }>("/api/boards/:board/space", async (request, reply) => {
    const body = boardSpaceInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setBoardSpace(services, request.params.board, request.person, body.data.space));
  });

  // Board settings (M3b-2, I-01): the Owner renames the question.
  app.put<{ Params: { board: string } }>("/api/boards/:board/question", { config: { limit: "writing" } }, async (request, reply) => {
    const body = renameQuestionInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await renameQuestion(services, request.params.board, request.person, body.data.question));
  });

  // The steelman's context (I-09, M7-2): the Owner writes it in Settings, or removes it with empty text.
  app.put<{ Params: { board: string } }>("/api/boards/:board/context", { config: { limit: "writing" } }, async (request, reply) => {
    const body = questionContextBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setQuestionContext(services, request.params.board, request.person, body.data.context));
  });

  // Closing (M3b-3, I-05): the Owner closes the board now, reopens it, or sets or clears the moment it closes.
  app.put<{ Params: { board: string } }>("/api/boards/:board/closed", async (request, reply) => answer(reply, await closeBoard(services, request.params.board, request.person)));
  app.delete<{ Params: { board: string } }>("/api/boards/:board/closed", async (request, reply) => answer(reply, await reopenBoard(services, request.params.board, request.person)));
  app.put<{ Params: { board: string } }>("/api/boards/:board/closing", async (request, reply) => {
    const body = closingInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    const at = body.data.closesAt === null ? null : new Date(body.data.closesAt);
    // A moment that isn't ahead is refused: Close now closes at once (Google Forms and Classroom take no past time).
    if (at && at.getTime() <= clock.now().getTime()) return reply.code(400).send({ reason: "invalid" });
    return answer(reply, await setClosingTime(services, request.params.board, request.person, at));
  });

  // Deleting a steelman (I-08): its Owner's. DELETE puts it in Recently deleted, for 30 days, and restore brings it back.
  // Erasing one now is a path of its own, so no request that means to delete one can erase it. None is counted.
  app.get("/api/boards/deleted", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    return { boards: await listDeleted(db, clock, request.person) };
  });
  app.delete<{ Params: { board: string } }>("/api/boards/:board", async (request, reply) => answer(reply, await deleteSteelman(services, request.params.board, request.person)));
  app.put<{ Params: { board: string } }>("/api/boards/:board/restore", async (request, reply) => answer(reply, await restoreSteelman(services, request.params.board, request.person)));
  app.delete<{ Params: { board: string } }>("/api/boards/deleted/:board", async (request, reply) => answer(reply, await eraseSteelman(services, request.params.board, request.person)));

  // The steelman's AI switch (K-04, M4b-1): a board setting, so the Owner's, and not once the board is closed.
  app.put<{ Params: { board: string } }>("/api/boards/:board/ai", async (request, reply) => {
    const body = aiSwitchInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setBoardAi(services, request.params.board, request.person, body.data.on));
  });

  // Report (M2-3): anyone who can read reports a wording, or withdraws their report.
  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/versions/:id/report", { config: { limit: "report" } }, async (request, reply) => {
    const body = reportInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setReport(services, request.params.board, request.person, request.params.id, body.data));
  });

  app.delete<{ Params: { board: string; id: string } }>("/api/boards/:board/versions/:id/report", async (request, reply) =>
    answer(reply, await withdrawReport(services, request.params.board, request.person, request.params.id)),
  );

  // Hide and restore (M2-4): an Editor or the Owner. "AI draft" only on a wording with the AI mark (M4f-5).
  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/versions/:id/hidden", async (request, reply) => {
    const body = hideWordingInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await hideWording(services, request.params.board, request.person, request.params.id, body.data.reason));
  });

  app.delete<{ Params: { board: string; id: string } }>("/api/boards/:board/versions/:id/hidden", async (request, reply) =>
    answer(reply, await restoreWording(services, request.params.board, request.person, request.params.id)),
  );

  // Share's people list (M2-2b): anyone who can read sees it; only the owner sets roles.
  app.get<{ Params: { board: string } }>("/api/boards/:board/people", async (request, reply) => {
    const role = await letIn(request.params.board, request.person, reply);
    if (!role) return reply;
    const people = await listPeople(db, request.params.board, request.person ? { id: request.person, role } : null);
    // Pending invitations by email (M3e-1), by address, to the Owner alone: nobody else is sent an invited address.
    return role === "owner" ? { people, invites: await listInvites(db, clock, request.params.board) } : { people };
  });

  app.put<{ Params: { board: string; account: string } }>("/api/boards/:board/people/:account", async (request, reply) => {
    const body = memberRoleInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setRole(services, request.params.board, request.person, request.params.account, body.data.role));
  });

  // Inviting by username, and Remove (M3b-7, H-01): the Owner's. An invitation is counted here, whatever the answer,
  // and never given back, so an unknown username counts too: the shared hook would give back every answer that isn't
  // 200 (architecture §7).
  app.post<{ Params: { board: string } }>("/api/boards/:board/invites", async (request, reply) => {
    if (request.person === null) return reply.code(401).send({ status: "refused", reason: "signed_out" });
    const wait = limiter.take("invite", request.person);
    if (wait !== null) return reply.code(429).header("retry-after", String(wait)).send({ status: "refused", reason: "too_many", retryAfter: wait });
    // An email address (M3e-1) is kept as a pending invitation; a username adds the account at once (M3b-7).
    if (request.body !== null && typeof request.body === "object" && "email" in request.body) {
      const byEmail = emailInviteInput.safeParse(request.body);
      // Never the issues, which would quote what was typed: an answer can reach a log, and an address mustn't (M-07).
      if (!byEmail.success) return reply.code(400).send({ reason: "invalid" });
      const invited = await inviteByEmail(services, ids, request.params.board, request.person, byEmail.data.email, byEmail.data.role);
      // Only a new invitation is emailed (M3e-3): the same address again, or a new role, sends nothing.
      if (invited.status !== "done" || invited.invitation !== "new") return answer(reply, invited);
      const email = await emailInvitation(request.params.board, request.person, byEmail.data.email, byEmail.data.role);
      const done: EmailInviteDone = { status: "done", seq: invited.seq, invitation: "new", email };
      return answer(reply, done);
    }
    const body = inviteInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await inviteByUsername(services, request.params.board, request.person, body.data.username, body.data.role));
  });

  // A pending invitation's role, and Cancel (M3e-1): the Owner's, under the same "share" rule. Not counted, as Remove isn't.
  app.put<{ Params: { board: string; invite: string } }>("/api/boards/:board/invites/:invite", async (request, reply) => {
    const body = inviteRoleInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setInviteRole(services, request.params.board, request.person, request.params.invite, body.data.role));
  });

  app.delete<{ Params: { board: string; invite: string } }>("/api/boards/:board/invites/:invite", async (request, reply) =>
    answer(reply, await cancelInvite(services, request.params.board, request.person, request.params.invite)),
  );

  app.delete<{ Params: { board: string; account: string } }>("/api/boards/:board/people/:account", async (request, reply) =>
    answer(reply, await removeMember(services, request.params.board, request.person, request.params.account)),
  );

  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/arguments/:id/importance", { config: { limit: "voting" } }, async (request, reply) => {
    const body = voteInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setImportance(services, request.params.board, request.person, request.params.id, body.data.value), () => saved(request, "vote_importance"));
  });

  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/versions/:id/articulation", { config: { limit: "voting" } }, async (request, reply) => {
    const body = voteInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setArticulation(services, request.params.board, request.person, request.params.id, body.data.value), () => saved(request, "vote_articulation"));
  });

  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/versions/:id/assessment", { config: { limit: "voting" } }, async (request, reply) => {
    const body = assessmentInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setAssessment(services, request.params.board, request.person, request.params.id, body.data), () => saved(request, "assess"));
  });

  // The two votes on a side's whole case (B-10, B-08, M5-2): agreeing with it, and, on the side the reader agrees with,
  // whether the strongest arguments for it are represented. Their events carry only the action's name (M5-4).
  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/options/:id/agreement", { config: { limit: "voting" } }, async (request, reply) => {
    const body = agreementInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setAgreement(services, request.params.board, request.person, request.params.id, body.data.agree), () => saved(request, "vote_agree"));
  });

  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/options/:id/strongest", { config: { limit: "voting" } }, async (request, reply) => {
    const body = strongestInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setStrongest(services, request.params.board, request.person, request.params.id, body.data.strongest), () => saved(request, "vote_strongest"));
  });

  // "Can't open it?" (M3a-3, C-02): anyone who can read reports a source; the reporter, an Editor, or the Owner clears it.
  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/sources/:id/unavailable", { config: { limit: "writing" } }, async (request, reply) =>
    answer(reply, await reportUnavailable(services, request.params.board, request.person, request.params.id)),
  );

  app.delete<{ Params: { board: string; id: string } }>("/api/boards/:board/sources/:id/unavailable", async (request, reply) =>
    answer(reply, await clearUnavailable(services, request.params.board, request.person, request.params.id)),
  );

  // Options (M3a-2, A-07): add one at the end, rename one, or delete an empty one. An Editor's and the Owner's.
  app.post<{ Params: { board: string } }>("/api/boards/:board/options", { config: { limit: "writing" } }, async (request, reply) => {
    const body = newOptionInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await addOption(services, request.params.board, request.person, body.data));
  });

  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/options/:id", { config: { limit: "writing" } }, async (request, reply) => {
    const body = renameOptionInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await renameOption(services, request.params.board, request.person, request.params.id, body.data.name));
  });

  app.delete<{ Params: { board: string; id: string } }>("/api/boards/:board/options/:id", async (request, reply) =>
    answer(reply, await deleteOption(services, request.params.board, request.person, request.params.id)),
  );

  // Restoring undoes a delete, so like Undo it isn't counted toward the writing limit (architecture §7).
  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/options/:id/restore", async (request, reply) =>
    answer(reply, await restoreOption(services, request.params.board, request.person, request.params.id)),
  );

  // Combine and separate (M3a-6, A-10), and undoing either by its change number: an Editor's and the Owner's.
  app.post<{ Params: { board: string; id: string } }>("/api/boards/:board/versions/:id/combine", { config: { limit: "writing" } }, async (request, reply) => {
    const body = combineInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await combineWording(services, request.params.board, request.person, request.params.id, body.data.into));
  });

  // What a combine would do, for the dialog before it (M3a-7): read by whoever may combine.
  app.get<{ Params: { board: string; id: string }; Querystring: { into?: string } }>("/api/boards/:board/versions/:id/combine", async (request, reply) => {
    const role = await letIn(request.params.board, request.person, reply);
    if (!role) return reply;
    const closing = await closingFor(db, clock.now(), request.params.board);
    const refused = can(request.person, role, "structure", { closed: closing?.closed ?? false });
    if (refused) return reply.code(STATUS_FOR[refused]).send({ status: "refused", reason: refused });
    const into = itemIdInput.safeParse(request.query.into);
    if (!into.success) return reply.code(400).send({ reason: "invalid" });
    const preview = await combinePreview(db, request.params.board, request.person, request.params.id, into.data);
    return preview ?? reply.code(404).send({ reason: "not_found" });
  });

  app.post<{ Params: { board: string; id: string } }>("/api/boards/:board/versions/:id/separate", { config: { limit: "writing" } }, async (request, reply) => {
    const body = separateInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await separateWording(services, request.params.board, request.person, request.params.id, body.data.argumentId));
  });

  // Not counted toward the writing limit: undoing never is (architecture §7), so a way back is always there.
  app.put<{ Params: { board: string; seq: string } }>("/api/boards/:board/changes/:seq/undo", async (request, reply) => {
    const seq = Number(request.params.seq);
    if (!Number.isSafeInteger(seq) || seq < 1) return reply.code(400).send({ reason: "invalid" });
    return answer(reply, await undoStructure(services, request.params.board, request.person, seq));
  });

  // History (M3a-4, J-03): the change log read back, for anyone who can read the board.
  app.get<{ Params: { board: string } }>("/api/boards/:board/history", async (request, reply) => {
    const role = await letIn(request.params.board, request.person, reply);
    if (!role) return reply;
    return { entries: await readHistory(db, request.params.board, request.person) };
  });

  app.post<{ Params: { board: string } }>("/api/boards/:board/arguments", { config: { limit: "writing" } }, async (request, reply) => {
    const body = newArgumentInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await addArgument(services, request.params.board, request.person, body.data), () => saved(request, "write_argument"));
  });

  app.post<{ Params: { board: string; id: string } }>("/api/boards/:board/arguments/:id/versions", { config: { limit: "writing" } }, async (request, reply) => {
    const body = newWordingInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await addWording(services, request.params.board, request.person, request.params.id, body.data), () => saved(request, "write_wording"));
  });

  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/versions/:id", { config: { limit: "writing" } }, async (request, reply) => {
    const body = editInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await editWording(services, request.params.board, request.person, request.params.id, body.data), () => saved(request, "edit_wording"));
  });

  app.delete<{ Params: { board: string; id: string } }>("/api/boards/:board/versions/:id", async (request, reply) =>
    answer(reply, await deleteWording(services, request.params.board, request.person, request.params.id)),
  );

  // Comments (D-01, M3b-8 and M3b-9): add one on the question, an option, or a wording, or a reply to a thread, and
  // delete your own. Comments and replies count against a limit of their own; deleting isn't counted, as deleting a
  // wording isn't.
  app.post<{ Params: { board: string } }>("/api/boards/:board/comments", { config: { limit: "comment" } }, async (request, reply) => {
    const body = newCommentInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await addComment(services, request.params.board, request.person, body.data));
  });

  // Where a comment's link leads (M3b-13, D-01, M-06): its state only, for anyone who can read the board. It answers 200
  // for an unknown comment too, so following a link to one logs no failed request in the browser.
  app.get<{ Params: { board: string; id: string } }>("/api/boards/:board/comments/:id", async (request, reply) => {
    const role = await letIn(request.params.board, request.person, reply);
    if (!role) return reply;
    return { comment: await commentLink(db, request.params.board, request.params.id) };
  });

  app.delete<{ Params: { board: string; id: string } }>("/api/boards/:board/comments/:id", async (request, reply) =>
    answer(reply, await deleteComment(services, request.params.board, request.person, request.params.id)),
  );

  // Resolving and reopening a thread (D-01, M3b-9): its author, the wording's author, or a moderator. Neither is counted.
  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/comments/:id/resolved", async (request, reply) =>
    answer(reply, await resolveThread(services, request.params.board, request.person, request.params.id)),
  );
  app.delete<{ Params: { board: string; id: string } }>("/api/boards/:board/comments/:id/resolved", async (request, reply) =>
    answer(reply, await reopenThread(services, request.params.board, request.person, request.params.id)),
  );

  // Reporting a comment (J-01, D-01; the class simulation, Dec 17): anyone who can read, on someone else's comment, or
  // withdrawing their report. Counted against the same limit as a wording's report.
  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/comments/:id/report", { config: { limit: "report" } }, async (request, reply) => {
    const body = commentReportInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await setCommentReport(services, request.params.board, request.person, request.params.id, body.data.reason));
  });
  app.delete<{ Params: { board: string; id: string } }>("/api/boards/:board/comments/:id/report", async (request, reply) =>
    answer(reply, await withdrawCommentReport(services, request.params.board, request.person, request.params.id)),
  );

  // Hiding and restoring a comment (M3b-14, D-01, J-02): an Editor or the Owner, on someone else's comment, as for a
  // wording. Neither is counted.
  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/comments/:id/hidden", async (request, reply) => {
    const body = hideInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await hideComment(services, request.params.board, request.person, request.params.id, body.data.reason));
  });
  app.delete<{ Params: { board: string; id: string } }>("/api/boards/:board/comments/:id/hidden", async (request, reply) =>
    answer(reply, await restoreComment(services, request.params.board, request.person, request.params.id)),
  );

  // Sources (C-01): add a new one to a wording, cite one already on the board, take one off, or edit one.
  app.post<{ Params: { board: string; id: string } }>("/api/boards/:board/versions/:id/sources", { config: { limit: "writing" } }, async (request, reply) => {
    const body = newSourceInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await addSource(services, request.params.board, request.person, request.params.id, body.data), () => saved(request, "add_source"));
  });

  app.put<{ Params: { board: string; id: string; source: string } }>("/api/boards/:board/versions/:id/sources/:source", { config: { limit: "writing" } }, async (request, reply) =>
    answer(reply, await citeSource(services, request.params.board, request.person, request.params.id, request.params.source)),
  );

  app.delete<{ Params: { board: string; id: string; source: string } }>("/api/boards/:board/versions/:id/sources/:source", async (request, reply) =>
    answer(reply, await unciteSource(services, request.params.board, request.person, request.params.id, request.params.source)),
  );

  app.put<{ Params: { board: string; id: string } }>("/api/boards/:board/sources/:id", { config: { limit: "writing" } }, async (request, reply) => {
    const body = sourceInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ reason: "invalid", issues: body.error.issues });
    return answer(reply, await editSource(services, request.params.board, request.person, request.params.id, body.data));
  });

  return app;
}

/** Whether a role sees a wording's open reports: an Editor's and the Owner's (M2-3). */
function moderates(role: Role): boolean {
  return role === "editor" || role === "owner";
}

/** A Fastify request's headers, as the web's Headers that Better Auth takes. */
function headersOf(headers: Record<string, string | string[] | undefined>): Headers {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) result.append(name, one);
  }
  return result;
}

/**
 * The caller's network, used only to count sign-in code requests, in memory (architecture §7). Behind Cloud Run,
 * the last X-Forwarded-For entry: Cloud Run appends the address it saw, and anything the caller sent goes in front of
 * it. Node joins repeated headers into one, in order. Otherwise, the connection's own address. An IPv6 address counts
 * by its first 64 bits, the block one home or school line is given, so a caller can't take a new address each time.
 */
export function callerNetwork(request: FastifyRequest, behindProxy: boolean): string {
  const forwarded = request.headers["x-forwarded-for"];
  const last = behindProxy && typeof forwarded === "string" ? forwarded.split(",").at(-1)?.trim() : undefined;
  return networkOf(last || request.socket.remoteAddress || "unknown");
}

/** Whether any text in a request's body, at any depth, holds a zero byte. */
function holdsZeroByte(value: unknown): boolean {
  if (typeof value === "string") return value.includes("\u0000");
  // Stripe's webhook body, kept as bytes: nothing stores it, and it is read only as JSON after its signature checks out.
  if (value instanceof Uint8Array) return false;
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(([key, inner]) => key.includes("\u0000") || holdsZeroByte(inner));
}

/** An IPv4 address as it is; an IPv6 address as its first four groups, written out in full. */
export function networkOf(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1]!;
  if (!address.includes(":")) return address;
  const [head, tail] = address.split("%")[0]!.split("::") as [string, string | undefined];
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups.slice(0, 4).map((group) => (parseInt(group, 16) || 0).toString(16)).join(":")}::/64`;
}

/** Sends a write's answer with the matching HTTP status. */

/** @param onSaved Told when the write was saved, not when it was already done or refused (server events, M2-12). */
function answer(reply: FastifyReply, result: WriteResult | SpaceWriteResult, onSaved?: () => void): FastifyReply {
  if (result.status === "not_found") return reply.code(404).send({ reason: "not_found" });
  if (result.status === "refused") return reply.code(STATUS_FOR[result.reason]).send(result);
  if (result.status === "done") onSaved?.();
  return reply.code(200).send(result);
}

/**
 * A job's start as the service answers it, for the test job (M4c-5), a check (M4e-6), and a draft (M4f-1, M4g-1). The statuses
 * follow the app's: a role that may not is 403 and a closed board 409 (STATUS_FOR); AI off, too few credits, a check's
 * refusals for the wording's state, and a draft's for the row's and for a draft of it already running are conflicts
 * with how things stand, 409; the hourly limit, the drafts' hourly limit, the jobs at once, the daily ceiling, the unpaid jobs' limit,
 * the hour's wait after a check with no verdict, and the new buyer's limit are 429, as the rate limits are; and a queue that refused is 503, since the job couldn't be handed on and its
 * credit came back.
 */
function jobStartReply(reply: FastifyReply, result: StartAndQueueResult): FastifyReply {
  if (result.status === "started") return reply.code(200).send({ status: "started", job: result.job, balance: result.balance } satisfies CheckStartAnswer);
  if (result.status === "queue_refused") return reply.code(503).send({ status: "queue_refused", job: result.job } satisfies CheckStartAnswer);
  switch (result.reason) {
    case "not_found":
      return reply.code(404).send({ reason: "not_found" });
    case "not_allowed": {
      // A deleted or suspended account is no longer signed in.
      const reason = result.because === "account" ? "signed_out" : result.because;
      return reply.code(STATUS_FOR[reason]).send({ status: "refused", reason } satisfies TestJobAnswer);
    }
    case "ai_off":
      return reply.code(409).send({ status: "refused", reason: "ai_off", offBy: result.offBy } satisfies TestJobAnswer);
    case "short":
      return reply.code(409).send({ status: "refused", reason: "short", price: result.price, balance: result.balance } satisfies TestJobAnswer);
    case "hourly_limit":
      return reply.code(429).send({ status: "refused", reason: "hourly_limit", limit: result.limit } satisfies TestJobAnswer);
    case "running_limit":
      return reply.code(429).send({ status: "refused", reason: "running_limit", limit: result.limit } satisfies TestJobAnswer);
    case "daily_ceiling":
      return reply.code(429).send({ status: "refused", reason: "daily_ceiling" } satisfies TestJobAnswer);
    case "unpaid_limit":
      return reply.code(429).send({ status: "refused", reason: "unpaid_limit" } satisfies TestJobAnswer);
    case "new_buyer_limit":
      return reply.code(429).send({ status: "refused", reason: "new_buyer_limit", limit: result.limit } satisfies TestJobAnswer);
    case "version_deleted":
    case "version_hidden":
    case "revision_changed":
    case "no_readable_source":
    case "already_checking":
    case "already_checked":
    case "nothing_changed":
      return reply.code(409).send({ status: "refused", reason: result.reason } satisfies CheckStartAnswer);
    case "too_soon":
      return reply.code(429).send({ status: "refused", reason: "too_soon" } satisfies CheckStartAnswer);
    case "argument_deleted":
    case "no_wording":
    case "already_drafting":
      return reply.code(409).send({ status: "refused", reason: result.reason } satisfies DraftStartAnswer);
    case "draft_hourly_limit":
      return reply.code(429).send({ status: "refused", reason: "draft_hourly_limit", limit: result.limit } satisfies DraftStartAnswer);
    case "option_deleted":
      return reply.code(409).send({ status: "refused", reason: result.reason } satisfies SideDraftStartAnswer);
    case "kind_paused":
      return reply.code(409).send({ status: "refused", reason: "kind_paused" } satisfies TestJobAnswer);
    case "price_changed":
      return reply.code(409).send({ status: "refused", reason: "price_changed", price: result.price } satisfies TestJobAnswer);
  }
}
