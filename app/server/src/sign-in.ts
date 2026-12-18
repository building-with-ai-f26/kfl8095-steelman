// Signing in (L-01; plans/architecture.md §7, decision 004), through Better
// Auth: a 6-digit code emailed to the person and typed into the page that
// asked for it; Google, through OpenID Connect; a session cookie; and a
// username picked after the first sign-in. Changing it later goes through
// PUT /api/account/username (L-04, username.ts), never through Better Auth,
// whose username plugin keeps a picked name as it is.
//
// Everything Better Auth is told lives here, so what it does is in one file:
// which of our tables and columns it uses, the code's rules, the cookie, and
// the limit on sign-in emails. The routes it may answer are listed in
// SIGN_IN_ROUTES; it has many more (passwords, deleting accounts…), and the
// service answers 404 for those.
//
// Two things Better Auth does its own way (architecture §7 and §8, agreed by
// the builder on Nov 13): it reads the system clock, not the Clock the
// service is given, and it keeps session tokens in the database as they are,
// not hashed.

import { createHash } from "node:crypto";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP, genericOAuth, username } from "better-auth/plugins";
import { sql } from "kysely";
import type { Kysely } from "kysely";
import { CODE_LASTS_MINUTES, SESSION_LASTS_DAYS, emailAddress, isAllowedUsername, USERNAME } from "@steelman/shared";
import type { Clock, IdSource } from "@steelman/shared";
import { giveStartCredits } from "./credits.ts";
import type { Db } from "./db/database.ts";
import type { EmailSender } from "./email.ts";
import { giveStarterBoard } from "./starter-board.ts";
import { claimFirstUsername } from "./username.ts";

export interface SignInDependencies {
  /** Where the site is, such as https://app.steelman-argument.com. Cookies are Secure when it's https, every answer then carries Strict-Transport-Security, and writes must come from it. */
  origin: string;
  /** Signs the session cookie. From the environment, never from a file (AGENTS.md rule 5). */
  secret: string;
  email: EmailSender;
  /** Google sign-in, when the service has a Google OAuth client. Without one, only email codes work. */
  google?: GoogleClient;
}

export interface GoogleClient {
  clientId: string;
  /** From the environment, never from a file (AGENTS.md rule 5). */
  clientSecret: string;
  /** Where Google describes itself. Only the tests change it, to point at their stand-in. */
  discoveryUrl?: string;
}

/** The Better Auth routes the service passes on, by method and path under /api/auth. */
export const SIGN_IN_ROUTES: ReadonlySet<string> = new Set([
  "POST /email-otp/send-verification-otp",
  "POST /sign-in/email-otp",
  // Picking a username at first sign-in. A picked one changes through PUT /api/account/username (L-04).
  "POST /update-user",
  "GET /get-session",
  "POST /sign-out",
  // Changing your email (M2-8c): a code to the new address, then the code.
  "POST /email-otp/request-email-change",
  "POST /email-otp/change-email",
  // Google: the browser asks to start, and Google sends it back here.
  "POST /sign-in/social",
  "GET /callback/google",
]);

/**
 * The routes in SIGN_IN_ROUTES that read a session: asking who is signed in, picking a username, asking for a code
 * to a new email, and changing the email. The service ends a suspended account's session before passing one of these
 * on, so Better Auth answers it as signed out (J-06, M3d-42, the builder's answer 12 of Nov 29). Sign-out is left out
 * and answers as it does today. The code and Google sign-in routes are left out too, because they make a session
 * rather than read one, and M3d-36 already refuses that session for a suspended account (SUSPENDED).
 */
export const SESSION_ROUTES: ReadonlySet<string> = new Set([
  "GET /get-session",
  "POST /update-user",
  "POST /email-otp/request-email-change",
  "POST /email-otp/change-email",
]);

/**
 * The routes that store a code: asking for one, and using a wrong one, which
 * puts the code back with one more try counted. For signing in, and for
 * changing your email.
 */
const CODE_ROUTES: ReadonlySet<string> = new Set(["/email-otp/send-verification-otp", "/sign-in/email-otp", "/email-otp/request-email-change", "/email-otp/change-email"]);

/** What a code or Google sign-in answers for a suspended account (J-06): the body's code, or Google's ?error=. */
export const SUSPENDED = "ACCOUNT_SUSPENDED";

/** An error's Postgres code, such as 55P03, or else its kind, such as Error: never its message. */
export function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  return error instanceof Error ? error.name : "unknown";
}

/** The most characters of one of Better Auth's messages that go to the log. */
const LOG_LINE_MOST = 300;

/**
 * One of Better Auth's messages, as it goes to the log: every word with an @
 * in it masked, then cut short. Better Auth quotes what a request sent (a
 * whole callbackURL), so a message can be a megabyte of a stranger's text.
 * It is masked word by word, in one pass: the pattern used before,
 * /\S+@\S+/, took time that grew with the square of a long word's length,
 * and one request could keep the service busy for minutes (SECURITY.md).
 */
export function logLine(message: string): string {
  return message
    .split(/(\s+)/)
    .map((word) => (word.includes("@") ? "<email>" : word))
    .join("")
    .slice(0, LOG_LINE_MOST);
}

/** What picking a username may carry, and what signing in with a code may carry. */
const USERNAME_FIELDS: ReadonlySet<string> = new Set(["username"]);
const CODE_SIGN_IN_FIELDS: ReadonlySet<string> = new Set(["email", "otp"]);

/** Refuses a request body unless it holds every one of `fields`, each as text, and no other field. */
function onlyText(body: unknown, fields: ReadonlySet<string>, message: string): void {
  const sent = body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const keys = Object.keys(sent);
  if (keys.length !== fields.size || keys.some((key) => !fields.has(key) || typeof sent[key] !== "string")) {
    throw new APIError("BAD_REQUEST", { code: "UNEXPECTED_FIELDS", message });
  }
}

/** What a request to start a Google sign-in may carry: which provider, and where to send the browser afterwards. */
const GOOGLE_START_FIELDS: ReadonlySet<string> = new Set(["provider", "callbackURL", "errorCallbackURL", "newUserCallbackURL"]);

/** Where Google publishes its OpenID Connect endpoints and signing keys. */
export const GOOGLE_DISCOVERY = "https://accounts.google.com/.well-known/openid-configuration";

/** The rules for codes and sessions (architecture §7). The two periods are in shared, where the privacy page's test reads them (M3d-37). */
const CODE_DIGITS = 6;
const CODE_LASTS_SECONDS = CODE_LASTS_MINUTES * 60;
const WRONG_TRIES_ALLOWED = 5;
const SESSION_LASTS_SECONDS = SESSION_LASTS_DAYS * 24 * 60 * 60;
const EMAILS_PER_ADDRESS_PER_HOUR = 5;
const HOUR = 60 * 60 * 1000;
/**
 * The first half of the Postgres lock that lets one request at a time count an
 * address's emails; the second half comes from the address's hash. Any number
 * no other lock in the app uses.
 */
export const SENT_EMAIL_LOCK = 7001;

const timestamps = { createdAt: "created_at", updatedAt: "updated_at" };

/** The person a request's session belongs to. */
export interface SignedIn {
  id: string;
  /** Null until they pick one. */
  username: string | null;
}

export function createSignIn({ db, clock, ids, origin, secret, email, google }: SignInDependencies & { db: Db; clock: Clock; ids: IdSource }) {
  /** Who is changing their email, by request, from before the change to after it. */
  const changing = new WeakMap<Request, { id: string; email: string }>();
  /** The account a request's session signs in, read before Better Auth answers it. */
  const sessionOf = async (headers: Headers | undefined) => (headers ? await auth.api.getSession({ headers }) : null)?.user ?? null;

  /** Gives the starter steelman (M-09). A failure never stops a sign-in: it leaves nothing behind, and the next sign-in tries again. */
  const starterBoard = async (account: string): Promise<void> => {
    try {
      await giveStarterBoard({ db, clock, ids }, account);
    } catch (error) {
      // No account in the log, and none of the error's message, which can quote a value. Its code says which failure it
      // was, such as 55P03 for two seconds behind a lock; it goes on the same line.
      console.error("sign-in error: the starter steelman wasn't given, and the next sign-in tries again", `(${errorCode(error)})`);
    }
  };

  const auth = betterAuth({
    appName: "Steelman",
    baseURL: origin,
    basePath: "/api/auth",
    secret,
    trustedOrigins: [origin],
    // Our Kysely, so Better Auth uses the same pool and our tables.
    database: { db: db as unknown as Kysely<Record<string, never>>, type: "postgres" },
    telemetry: { enabled: false },
    // Without a log of its own, Better Auth would print what went wrong, which can include an address.
    logger: { level: "error", log: (level, message) => console.error(`sign-in ${level}: ${logLine(message)}`) },
    // Our own limit is below, counted per address in Postgres. Better Auth's is per IP, in memory.
    rateLimit: { enabled: false },
    user: { modelName: "account", fields: { emailVerified: "email_verified", ...timestamps } },
    session: {
      modelName: "sign_in.session",
      fields: { userId: "account_id", expiresAt: "expires_at", ...timestamps },
      expiresIn: SESSION_LASTS_SECONDS,
    },
    account: {
      modelName: "sign_in.sign_in_method",
      fields: { userId: "account_id", providerId: "provider", accountId: "provider_subject", ...timestamps },
      // A Google account joins the account with the same email, when both
      // emails are verified (architecture §7): Better Auth's defaults, spelled out.
      accountLinking: { enabled: true, requireLocalEmailVerified: true, updateUserInfoOnLink: false },
      // Google's tokens aren't kept (see the hooks below), so there's nothing to refresh on each sign-in.
      updateAccountOnSignIn: false,
    },
    verification: { modelName: "sign_in.sign_in_code", fields: { expiresAt: "expires_at", ...timestamps } },
    advanced: {
      database: {
        generateId: () => ids.itemId(),
        // Better Auth checks at start that every column it knows of exists, the
        // optional ones included. Ours leave out what Steelman doesn't keep: a
        // session's IP address and browser, and a sign-in method's password and
        // the tokens Google hands out. The tests check the columns it does use.
        validateSchema: false,
      },
      // Not kept: the session table has no place for them (architecture §7, "What we collect").
      ipAddress: { disableIpTracking: true },
      useSecureCookies: origin.startsWith("https://"),
      // Better Auth's own check that a request, and any address it should send
      // the browser to afterwards, is from our site. Better Auth turns it off
      // when NODE_ENV is "test"; on here, so the tests run what's deployed.
      disableOriginCheck: false,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
    },
    databaseHooks: {
      // Better Auth would record the browser's user agent with each session. Steelman doesn't keep it.
      session: {
        create: {
          before: async (session) => {
            // A suspended account gets no session (J-06, M3d-36; finding F8). This runs only once the code or Google
            // has proved the address, for both, so only someone who could sign in learns why they can't. Better
            // Auth's own ban (its admin plugin) refuses the same way. Google's sign-in sends the browser back with
            // ?error=ACCOUNT_SUSPENDED.
            const account = await db.selectFrom("account").select("suspended_at").where("id", "=", session.userId).executeTakeFirst();
            if (account?.suspended_at) throw new APIError("FORBIDDEN", { code: SUSPENDED, message: "This account is suspended." });
            // Every account starts with free credits (K-04, Dec 17). They are given here and not where the account is made,
            // because Better Auth runs its hook after that write, so a crash between the two would lose them. Without a
            // session nobody can use the account, so none is ever used before its credits are there. Each email address
            // gets them once, ever (Dec 18): the secret keys the hash that remembers it (migration 0041).
            await giveStartCredits(db, session.userId, clock.now(), secret);
            // And with a steelman of its own, so nobody's first Home is empty (M-09, Dec 17).
            await starterBoard(session.userId);
            // Better Auth merges what this returns over the session, so the two are blanked rather than left out.
            return { data: { ...session, userAgent: undefined, ipAddress: undefined } };
          },
        },
        update: {
          // Better Auth renews a session in use once a day. That reaches a person the version before this one signed up
          // while it was being replaced, who has a session and no starting credits. A session that ended at that moment
          // was not renewed, and Better Auth then passes null, whatever its types say. It also remembers the address of an
          // account that had its credits before migration 0041, so deleting that account doesn't free the address.
          after: async (session: { userId: string } | null) => {
            if (!session) return;
            await giveStartCredits(db, session.userId, clock.now(), secret);
            // The same for the starter steelman, which an account made before December 17 gets here if it is on none.
            await starterBoard(session.userId);
          },
        },
      },
      // Better Auth would keep Google's tokens with the sign-in method. Steelman
      // only needs to know who the person is at Google, so it keeps none.
      account: {
        create: { before: async (method) => ({ data: { ...method, ...NO_TOKENS } }) },
        update: { before: async (method) => ({ data: { ...method, ...NO_TOKENS } }) },
      },
      // An address has one sign-in code at a time. Better Auth replaces the old
      // one by trying to add the new one, and on failing, deleting the old and
      // adding again: requests that arrive together can fail twice, and answer
      // with a server error. So on the routes that store a code, it's stored
      // here, in one statement that can't collide, and Better Auth adds nothing.
      verification: {
        create: {
          before: async (code, context) => {
            if (!CODE_ROUTES.has(context?.path ?? "")) return;
            await storeCode(db, ids.itemId(), code);
            return false;
          },
        },
      },
    },
    // Where a Google sign-in that fails sends the browser, with ?error=… added,
    // unless the sign-in page asked for somewhere else.
    onAPIError: { errorURL: `${origin}/` },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Starting a Google sign-in takes only what Steelman's page sends.
        // Better Auth would also take a Google ID token posted by the page
        // (skipping the redirect, whose ID token is bound to this sign-in by
        // its nonce), more Google scopes, and data of the page's own to keep
        // in the database until Google answers.
        if (ctx.path === "/sign-in/social") {
          const fields = Object.keys((ctx.body as Record<string, unknown> | undefined) ?? {});
          if (fields.some((field) => !GOOGLE_START_FIELDS.has(field))) {
            throw new APIError("BAD_REQUEST", { code: "GOOGLE_START_FIELDS", message: "Start a Google sign-in with the provider and where to go afterwards, nothing else." });
          }
        }
        // These two take only what Steelman's pages send, as text (SECURITY.md). Better Auth would also store a
        // name and a picture of any length, and its "picked once" and shape checks skip a username that isn't
        // text: null cleared a picked username, so it could be picked again.
        if (ctx.path === "/update-user") {
          onlyText(ctx.body, USERNAME_FIELDS, "Send the username you picked, as text, and nothing else.");
          return claimAtFirstSignIn(ctx.headers, (ctx.body as { username: string }).username);
        }
        // One address is one account, however it's written (L-01, M3d-32): from here on, Better Auth sees each address
        // in its one form, emailAddress(), so the code's key, the account lookup, and what's stored all agree with the
        // database's unique index. Better Auth itself only lowers the case. Anything that isn't text is left as it
        // came, for Better Auth's own check to refuse.
        if (ctx.path === "/sign-in/email-otp") {
          onlyText(ctx.body, CODE_SIGN_IN_FIELDS, "Send the email address and the code, as text, and nothing else.");
          return inOneForm(ctx.body, "email");
        }
        if (ctx.path === "/email-otp/request-email-change") {
          await beforeEmailChangeCode(ctx.headers, (ctx.body as { newEmail?: unknown } | undefined)?.newEmail);
          return inOneForm(ctx.body, "newEmail");
        }
        if (ctx.path === "/email-otp/change-email") {
          const person = await sessionOf(ctx.headers);
          if (person && ctx.request) changing.set(ctx.request, { id: person.id, email: person.email });
          return inOneForm(ctx.body, "newEmail");
        }
        if (ctx.path !== "/email-otp/send-verification-otp") return;
        const sent = (ctx.body as { email?: unknown } | undefined)?.email;
        const address = typeof sent === "string" ? emailAddress(sent) : String(sent ?? "").toLowerCase();
        if (!(await mayEmail(db, clock, address))) {
          throw new APIError("TOO_MANY_REQUESTS", { code: "TOO_MANY_EMAILS", message: "Too many sign-in emails to this address. Try again in an hour." });
        }
        return inOneForm(ctx.body, "email");
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/email-otp/change-email") return;
        const before = ctx.request ? changing.get(ctx.request) : undefined;
        // Only a change that happened: Better Auth answers { success: true }, and the account now has the new email.
        // (A request it refuses before it starts, such as one with no code, isn't one of its own APIErrors.)
        if (!before || (ctx.context.returned as { success?: unknown } | undefined)?.success !== true) return;
        const now = await db.selectFrom("account").select("email").where("id", "=", before.id).executeTakeFirst();
        if (!now?.email || emailAddress(now.email) === emailAddress(before.email)) return;
        await afterEmailChanged(before, emailAddress(now.email));
      }),
    },
    plugins: [
      emailOTP({
        otpLength: CODE_DIGITS,
        expiresIn: CODE_LASTS_SECONDS,
        allowedAttempts: WRONG_TRIES_ALLOWED,
        storeOTP: "hashed",
        // Asking again makes a new code and cancels the old one.
        resendStrategy: "rotate",
        async sendVerificationOTP({ email: to, otp, type }) {
          if (type === "sign-in") await email.sendSignInCode(to, otp);
          if (type === "change-email") await email.sendEmailChangeCode(to, otp);
        },
        // A code to the new address is the check; no recent sign-in is asked for (as Notion, the builder's decision Nov 22).
        changeEmail: { enabled: true, verifyCurrentEmail: false },
      }),
      username({
        minUsernameLength: USERNAME.min,
        maxUsernameLength: USERNAME.max,
        usernameValidator: isAllowedUsername,
        // Kept in lower case, so "Dana_K" and "dana_k" are one name.
        usernameNormalization: (name) => name.toLowerCase(),
        displayUsername: false,
        immutableUsername: true,
      }),
      ...(google ? [googleSignIn(google)] : []),
    ],
  });

  /**
   * Picking a username after the first sign-in (L-01) claims it as a username change does (L-04, username.ts): under
   * the name's lock, checking both account and username_hold, so a name someone changed away from stays theirs for
   * its 30 days. A held name is refused with the username plugin's own "taken" code, which the sign-in page turns
   * into "<name> is taken.". Signed out, a name of the wrong shape, or a second pick are left to Better Auth.
   */
  async function claimAtFirstSignIn(headers: Headers | undefined, typed: string): Promise<void> {
    const person = await sessionOf(headers);
    if (!person) return;
    if ((await claimFirstUsername(db, clock, person.id, typed)) === "taken") {
      throw new APIError("BAD_REQUEST", { code: "USERNAME_IS_ALREADY_TAKEN", message: "Username is already taken. Please try another." });
    }
  }

  /**
   * Before a code for a new email is sent: the new address's limit of five
   * emails an hour, as for signing in. If another account already uses the
   * address, Better Auth sends no code and still answers that it did, so the
   * form can't be used to find out who has an account; the address is told
   * instead, so its owner isn't left waiting for a code.
   */
  async function beforeEmailChangeCode(headers: Headers | undefined, newEmail: unknown): Promise<void> {
    const person = await sessionOf(headers);
    const address = typeof newEmail === "string" ? emailAddress(newEmail) : "";
    // Better Auth refuses these itself: signed out, not an address, or the same email.
    if (!person || !address.includes("@") || address === emailAddress(person.email)) return;
    if (!(await mayEmail(db, clock, address))) {
      throw new APIError("TOO_MANY_REQUESTS", { code: "TOO_MANY_EMAILS", message: "Too many emails to this address. Try again in an hour." });
    }
    // As the unique index compares them, in lower case after Unicode NFKC (M3d-32). A deleted account's email is erased, so it doesn't count.
    const other = await db.selectFrom("account").select("id").where(sql<string>`lower(normalize(email, NFKC))`, "=", address).executeTakeFirst();
    if (other) await email.sendEmailInUse(address);
  }

  /**
   * Once the email has changed: Google signs in only with the new address, so
   * a Google account joined through the old one is let go (it joins again if
   * its email is the new one); and the old address is told, as Notion does.
   */
  async function afterEmailChanged(before: { id: string; email: string }, newEmail: string): Promise<void> {
    // The email has changed either way, so neither failing turns the answer into an error. No address in the log.
    try {
      await db.deleteFrom("sign_in.sign_in_method").where("account_id", "=", before.id).where("provider", "=", "google").execute();
    } catch {
      console.error("sign-in error: couldn't let go of Google after an email change");
    }
    try {
      await email.sendEmailChanged(before.email, newEmail);
    } catch {
      console.error("sign-in error: couldn't send the note to the old address after an email change");
    }
  }

  return {
    /** Answers a request to /api/auth/…, if it is one of SIGN_IN_ROUTES. */
    handle(request: Request): Promise<Response> {
      return auth.handler(request);
    },
    /** Who a request's session cookie signs in, or null. */
    async personFor(headers: Headers): Promise<SignedIn | null> {
      const session = await auth.api.getSession({ headers });
      if (!session) return null;
      // Suspending ends the account's sessions, but one written as it ran could outlive it: a suspended account is
      // signed out on every route either way (J-06, M3d-36). Such a session is ended here too, so the next
      // get-session answers signed out and the web shows the person as signed out rather than half signed in.
      const account = await db.selectFrom("account").select("suspended_at").where("id", "=", session.user.id).executeTakeFirst();
      if (!account) return null;
      if (account.suspended_at !== null) {
        await db.deleteFrom("sign_in.session").where("account_id", "=", session.user.id).execute();
        return null;
      }
      return { id: session.user.id, username: (session.user as { username?: string | null }).username ?? null };
    },
  };
}

export type SignIn = ReturnType<typeof createSignIn>;

/** Every token field Better Auth has for a sign-in method, emptied. */
const NO_TOKENS = {
  accessToken: undefined,
  refreshToken: undefined,
  idToken: undefined,
  accessTokenExpiresAt: undefined,
  refreshTokenExpiresAt: undefined,
  scope: undefined,
  password: undefined,
};

/**
 * Google through standard OpenID Connect: its endpoints and keys come from its
 * discovery document, so the tests can point the same code at their stand-in.
 * Better Auth checks the ID token before `getUserInfo` sees it: Google's
 * signature, issuer, our client ID as its audience, its expiry, and the nonce
 * that ties it to this sign-in.
 */
function googleSignIn({ clientId, clientSecret, discoveryUrl = GOOGLE_DISCOVERY }: GoogleClient) {
  return genericOAuth({
    config: [
      {
        providerId: "google",
        name: "Google",
        discoveryUrl,
        clientId,
        clientSecret,
        // Who the person is and their email; not their Google profile.
        scopes: ["openid", "email"],
        pkce: true,
        // Refuse to start if Google's keys can't be found to check the ID token.
        requireIdTokenVerification: true,
        accountSubject: ({ profile }) => String(profile.id),
        async getUserInfo(tokens) {
          const claims = tokens.idToken ? claimsOf(tokens.idToken) : {};
          const identity = acceptGoogleIdentity(claims);
          if (!identity) return null;
          // Steelman keeps no name or picture from Google (architecture §7, "What we collect").
          // emailVerified is Google's own claim, so Better Auth's check before
          // joining accounts stays a second line behind acceptGoogleIdentity.
          return { id: identity.sub, email: identity.email, emailVerified: claims.email_verified === true, name: "", image: undefined };
        },
      },
    ],
  });
}

/** The claims in an ID token. Only after Better Auth has checked its signature. */
function claimsOf(idToken: string): Record<string, unknown> {
  try {
    const claims: unknown = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8"));
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Whether Steelman accepts the person Google's ID token describes, and if so
 * who they are: Google's ID for them (`sub`) and their email. Null refuses the
 * sign-in, and Better Auth sends the browser back with an error.
 */
export function acceptGoogleIdentity(claims: Record<string, unknown>): { sub: string; email: string } | null {
  const { sub, email, email_verified: verified } = claims;
  // Only an email Google has verified (architecture §7). Strictly `true`: a
  // claim that is missing, false, or anything else refuses.
  if (verified !== true) return null;
  // `sub` is who the person is at Google, for good; the email can change.
  if (typeof sub !== "string" || sub === "" || typeof email !== "string") return null;
  // In its one form (M3d-32), so Better Auth finds the account a code made for the same address and adds Google to
  // it, instead of making a second account. The @ is checked after, so a full-width ＠ counts as one.
  const address = emailAddress(email);
  if (!address.includes("@")) return null;
  return { sub, email: address };
}

/**
 * The request's body with one field's address in its one form (M3d-32), as a before hook returns it: Better Auth
 * merges it over the request before its own checks run. A field that isn't text is left alone.
 */
function inOneForm(body: unknown, field: "email" | "newEmail"): { context: { body: Record<string, unknown> } } | undefined {
  const fields = body as Record<string, unknown> | undefined;
  const written = fields?.[field];
  if (typeof written !== "string") return undefined;
  return { context: { body: { ...fields, [field]: emailAddress(written) } } };
}

/**
 * Counts this sign-in email against its address's limit, or says the limit is reached.
 *
 * Counting and adding happen while holding a lock on the address, so requests
 * that arrive together, at any copy of the service, take their turns: without
 * it, each could count four and all be sent (M2-6a). The lock is Postgres's,
 * held until the transaction ends, so it's shared by every copy and can't be
 * left behind. Other addresses almost always take other locks, so they rarely wait.
 */
async function mayEmail(db: Db, clock: Clock, address: string): Promise<boolean> {
  const addressHash = createHash("sha256").update(address).digest("hex");
  const now = clock.now();
  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(${SENT_EMAIL_LOCK}, hashtext(${addressHash}))`.execute(trx);
    const { sent } = await trx
      .selectFrom("sign_in.sent_email")
      .select((eb) => eb.fn.countAll<string>().as("sent"))
      .where("address_hash", "=", addressHash)
      .where("sent_at", ">", new Date(now.getTime() - HOUR))
      .executeTakeFirstOrThrow();
    if (Number(sent) >= EMAILS_PER_ADDRESS_PER_HOUR) return false;
    await trx.insertInto("sign_in.sent_email").values({ address_hash: addressHash, sent_at: now }).execute();
    return true;
  });
}

/**
 * Stores a sign-in code in place of the address's old one, if any, in one
 * statement, so codes stored at the same moment can't collide. Of two codes,
 * the one that expires later stays: a new code replaces the old, and a code put
 * back after a wrong try doesn't replace a newer one sent meanwhile. Two that
 * expire at the same millisecond (only codes sent at the same moment) go to the
 * last stored.
 */
async function storeCode(db: Db, id: string, code: { identifier: string; value: string; expiresAt: Date; createdAt: Date; updatedAt: Date }): Promise<void> {
  await db
    .insertInto("sign_in.sign_in_code")
    .values({ id, identifier: code.identifier, value: code.value, expires_at: code.expiresAt, created_at: code.createdAt, updated_at: code.updatedAt })
    .onConflict((conflict) =>
      conflict
        .column("identifier")
        .doUpdateSet((eb) => ({
          id: eb.ref("excluded.id"),
          value: eb.ref("excluded.value"),
          expires_at: eb.ref("excluded.expires_at"),
          created_at: eb.ref("excluded.created_at"),
          updated_at: eb.ref("excluded.updated_at"),
        }))
        .where(sql<boolean>`excluded.expires_at >= sign_in_code.expires_at`),
    )
    .execute();
}
