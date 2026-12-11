// The fetcher's startup checks (M4e-3, K-02). The fetcher opens addresses
// strangers supply, so it must hold no database address and no secret. A slip
// in Terraform that hands it one stops the start, with one sentence that names
// the setting and never its value.

import { describe, expect, test } from "vitest";
import { isSecretSetting, readFetcherSettings } from "../../src/fetcher/settings.ts";

const VALUE = "a-value-that-must-never-be-printed";

describe("settings the fetcher refuses", () => {
  test("M4e-3, K-02: DATABASE_URL stops the start, and the sentence names it without its value", () => {
    const checked = readFetcherSettings({ DATABASE_URL: `postgres://user:${VALUE}@db/steelman` }, { deployed: false });
    expect(checked).toEqual({ ok: false, sentence: "The fetcher was given DATABASE_URL, and it must hold no database address or secret, so it doesn't start." });
  });

  test.each(["OPENROUTER_API_KEY", "RESEND_API_KEY", "BETTER_AUTH_SECRET", "STRIPE_WEBHOOK_SECRET", "SERVICE_DATABASE_PASSWORD", "some_lower_key"])(
    "M4e-3, K-02: a setting named %s stops the start",
    (name) => {
      const checked = readFetcherSettings({ [name]: VALUE, APP_ENVIRONMENT: "staging" }, { deployed: true });
      expect(checked).toEqual({ ok: false, sentence: `The fetcher was given ${name}, and it must hold no database address or secret, so it doesn't start.` });
      expect(JSON.stringify(checked)).not.toContain(VALUE);
    },
  );

  test("M4e-3, K-02: two such settings are both named in one sentence", () => {
    const checked = readFetcherSettings({ DATABASE_URL: VALUE, OPENROUTER_API_KEY: VALUE }, { deployed: false });
    expect(checked).toEqual({ ok: false, sentence: "The fetcher was given DATABASE_URL and OPENROUTER_API_KEY, and it must hold no database address or secret, so it doesn't start." });
  });

  test("M4e-3, K-02: a name that only contains KEY, or a setting left empty, doesn't stop it", () => {
    expect(readFetcherSettings({ KEYBOARD: "us", MONKEY_BUSINESS: "x", OPENROUTER_API_KEY: "", PATH: "/usr/bin" }, { deployed: false })).toEqual({ ok: true, value: { environment: "local" } });
  });
});

describe("the wider filter", () => {
  test.each(["DB_PASSWORD", "PGPASSWORD", "GITHUB_TOKEN", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "GOOGLE_APPLICATION_CREDENTIALS", "AWS_CREDENTIALS_FILE"])(
    "M4e-3, K-02: a setting named %s stops the start, and the sentence names it without its value",
    (name) => {
      const checked = readFetcherSettings({ [name]: VALUE, APP_ENVIRONMENT: "staging" }, { deployed: true });
      expect(checked).toEqual({ ok: false, sentence: `The fetcher was given ${name}, and it must hold no database address or secret, so it doesn't start.` });
      expect(JSON.stringify(checked)).not.toContain(VALUE);
    },
  );

  test.each([
    ["REDIS_URL", `redis://default:${VALUE}@cache.internal:6379`],
    ["UPSTREAM", `https://someone:${VALUE}@example.com/path`],
    ["MIRROR", `postgresql://user:${VALUE}@10.0.0.5/steelman`],
  ])("M4e-3, K-02: a setting whose value is an address with a password in it, %s, stops the start without its value", (name, value) => {
    const checked = readFetcherSettings({ [name]: value, APP_ENVIRONMENT: "staging" }, { deployed: true });
    expect(checked).toEqual({ ok: false, sentence: `The fetcher was given ${name}, and it must hold no database address or secret, so it doesn't start.` });
    expect(JSON.stringify(checked)).not.toContain(VALUE);
  });

  test("M4e-3, K-02: what Cloud Run sets on every service, and addresses with no password, pass", () => {
    const cloudRun = { K_SERVICE: "steelman-fetcher", K_REVISION: "steelman-fetcher-00042-abc", K_CONFIGURATION: "steelman-fetcher", PORT: "8080", APP_ENVIRONMENT: "staging" };
    expect(readFetcherSettings(cloudRun, { deployed: true })).toEqual({ ok: true, value: { environment: "staging" } });
    for (const [name, value] of [
      ["HOME_PAGE", "https://example.com/a:b@c"],
      ["PROXY", "http://proxy.internal:3128"],
      ["MAILTO", "mailto:someone@example.com"],
      ["TOKENIZER", "words"],
      ["NODE_OPTIONS", "--max-old-space-size=512"],
    ]) {
      expect(isSecretSetting(name!, value), name).toBe(false);
    }
  });
});

describe("the environment", () => {
  test("M4e-3, K-02: deployed with no APP_ENVIRONMENT, it doesn't start", () => {
    expect(readFetcherSettings({}, { deployed: true })).toEqual({
      ok: false,
      sentence: "APP_ENVIRONMENT isn't set, and a deployed fetcher needs it to say whether it runs in staging or production, so the fetcher doesn't start.",
    });
  });

  test("M4e-3, K-02: an unknown APP_ENVIRONMENT doesn't start", () => {
    expect(readFetcherSettings({ APP_ENVIRONMENT: "prod" }, { deployed: true })).toEqual({ ok: false, sentence: "APP_ENVIRONMENT must be local, staging, or production, so the fetcher doesn't start." });
  });

  test("M4e-3, K-02: not deployed, it is local; deployed, it is what APP_ENVIRONMENT says", () => {
    expect(readFetcherSettings({}, { deployed: false })).toEqual({ ok: true, value: { environment: "local" } });
    expect(readFetcherSettings({ APP_ENVIRONMENT: "staging" }, { deployed: true })).toEqual({ ok: true, value: { environment: "staging" } });
    expect(readFetcherSettings({ APP_ENVIRONMENT: "production" }, { deployed: true })).toEqual({ ok: true, value: { environment: "production" } });
  });
});
