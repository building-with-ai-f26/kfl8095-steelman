// The unsubscribe link (L-07, M3e-5; plans/architecture.md §7, "One write needs
// no session"). Mail providers send the one-click request with no cookie and
// no Origin (RFC 8058), so the link itself says who and which email: one
// sealed value for an account and a kind of email, made with node:crypto
// under a key derived from the service's sign-in secret, with nothing stored.
//
// The key comes from HKDF with a label of its own, so it is never the key that
// signs session cookies, and a value made for one use can't be read as the
// other. AES-256-GCM both hides the account's ID, so a log or PostHog that sees
// a link can't read an account from it, and refuses any value that was
// changed, cut short, or made under another secret. Each seal uses a fresh
// random IV, so two links for the same account don't match.

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * The emails a person can stop: the daily replies, closing soon, or, from the daily email's own header and footer
 * (M3e-6), "all", which turns both off, since one-click unsubscribe must stop the email it came in.
 */
export const EMAIL_KINDS = ["replies", "closing", "all"] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

/** HKDF's label for this use alone. */
const LABEL = "steelman unsubscribe link v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Longer than any sealed value, so a stranger's megabyte is refused before any work. */
const MOST = 200;

function keyFor(secret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "", LABEL, 32));
}

/** Seals an account and a kind into the value an unsubscribe link carries, in base64url. */
export function sealUnsubscribe(secret: string, account: string, kind: EmailKind): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keyFor(secret), iv);
  const sealed = Buffer.concat([cipher.update(JSON.stringify({ a: account, k: kind }), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url");
}

/** Opens a link's value, or null for one this service didn't make, or that was changed or cut short. */
export function openUnsubscribe(secret: string, value: unknown): { account: string; kind: EmailKind } | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MOST || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length <= IV_BYTES + TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", keyFor(secret), bytes.subarray(0, IV_BYTES));
    decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const opened: unknown = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8"));
    const { a, k } = (opened ?? {}) as { a?: unknown; k?: unknown };
    return typeof a === "string" && (EMAIL_KINDS as readonly unknown[]).includes(k) ? { account: a, kind: k as EmailKind } : null;
  } catch {
    return null;
  }
}
