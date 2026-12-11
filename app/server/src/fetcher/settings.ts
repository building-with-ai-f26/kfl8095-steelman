// The fetcher's startup checks (M4e-3, K-02; plans/decisions/010). The
// fetcher opens addresses that strangers supply, so it must hold no database
// address and no secret (plans/ai-buildout.md §6). A slip in Terraform that
// hands it one stops the start, with one sentence that names the setting and
// never its value, because the sentence goes to the deploy's logs.
//
// What it reads:
//
//   APP_ENVIRONMENT  local when the process isn't deployed. A deployed
//                    fetcher must say whether it runs in staging or production.
//   HOST, PORT       read by fetcher-main.ts.
//
// What it refuses, when it holds a value: DATABASE_URL; any setting whose
// name ends in _KEY, _SECRET, PASSWORD, or _TOKEN, or contains CREDENTIALS;
// and any setting whose value is an address with a password in it
// (scheme://user:password@host). What Cloud Run sets on every service
// (K_SERVICE, K_REVISION, K_CONFIGURATION, and PORT) passes.

export type FetcherEnvironment = "local" | "staging" | "production";

export type FetcherChecked = { ok: true; value: { environment: FetcherEnvironment } } | { ok: false; sentence: string };

const ENVIRONMENTS: readonly string[] = ["local", "staging", "production"] satisfies FetcherEnvironment[];

/** An address with a password in it: a scheme, then a user name, a colon, something, and an @ before the host. */
const ADDRESS_WITH_PASSWORD = /[a-z][a-z0-9+.-]*:\/\/[^\s/@:]*:[^\s/@]*@/i;

/** True for a setting the fetcher must never be given: by its name, or by a value that is an address with a password. */
export function isSecretSetting(name: string, value: string | undefined): boolean {
  if ((value ?? "").trim() === "") return false;
  const upper = name.toUpperCase();
  const byName = upper === "DATABASE_URL" || upper.endsWith("_KEY") || upper.endsWith("_SECRET") || upper.endsWith("PASSWORD") || upper.endsWith("_TOKEN") || upper.includes("CREDENTIALS");
  return byName || ADDRESS_WITH_PASSWORD.test(value ?? "");
}

/** Joins names as a sentence does: "A", "A and B", "A, B, and C". */
function joined(names: string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

/** Checks the fetcher's settings. `deployed` says whether the process runs in the container. */
export function readFetcherSettings(settings: Record<string, string | undefined>, { deployed }: { deployed: boolean }): FetcherChecked {
  const given = Object.keys(settings).filter((name) => isSecretSetting(name, settings[name]));
  if (given.length > 0) {
    return { ok: false, sentence: `The fetcher was given ${joined(given)}, and it must hold no database address or secret, so it doesn't start.` };
  }
  const raw = settings.APP_ENVIRONMENT?.trim() ?? "";
  if (raw !== "") {
    if (ENVIRONMENTS.includes(raw)) return { ok: true, value: { environment: raw as FetcherEnvironment } };
    return { ok: false, sentence: "APP_ENVIRONMENT must be local, staging, or production, so the fetcher doesn't start." };
  }
  if (!deployed) return { ok: true, value: { environment: "local" } };
  return { ok: false, sentence: "APP_ENVIRONMENT isn't set, and a deployed fetcher needs it to say whether it runs in staging or production, so the fetcher doesn't start." };
}
