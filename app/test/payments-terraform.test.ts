import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// Stripe's two secrets, the switch that gives them to the service, and the alert on the payment log lines
// (M4d-9 in plans/build-plan.md; K-04; plans/ai-buildout.md §4). The builder fills each secret; Terraform writes
// only the placeholder, which the service refuses at startup, so the service gets the two settings only once the
// builder turns payments_on on. Read from the Terraform as written: nothing here proves what Google holds, which
// is checked on staging after the builder's apply.

const ROOT = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const MODULE = read("infra/modules/steelman/main.tf");
const VARIABLES = read("infra/modules/steelman/variables.tf");
const OUTPUTS = read("infra/modules/steelman/outputs.tf");
const ROOTS = ["staging", "production"].map((name) => ({ name, terraform: read(`infra/${name}/main.tf`) }));
const STRIPE_SECRETS = ["stripe-secret-key", "stripe-webhook-secret"];
const SETTINGS = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"];

/** The body of a Terraform block, from its opening brace to the one that closes it. */
function block(source: string, opening: string): string {
  const start = source.indexOf(`${opening} {`);
  if (start < 0) expect.fail(`No block ${opening}`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  return expect.fail(`Block ${opening} never closes`);
}

function resources(source: string): { type: string; name: string; body: string }[] {
  return [...source.matchAll(/^resource "(\w+)" "(\w+)" \{/gm)].map((match) => ({ type: match[1]!, name: match[2]!, body: block(source, `resource "${match[1]!}" "${match[2]!}"`) }));
}

const isGrant = (type: string) => /_iam_(member|binding|policy)$/.test(type);
const STRIPE = /stripe-(secret-key|webhook-secret)/;

/**
 * Every account that may read a Stripe secret, with where the right comes from: an entry of the secret_readers
 * local that names a Stripe secret, any other grant that names one, and any project-wide Secret Manager role,
 * which reads every secret in the project.
 */
function stripeReaders(source: string): string[] {
  const found: string[] = [];
  const readers = /secret_readers = \{([^}]*)\}/.exec(source)?.[1] ?? "";
  for (const entry of readers.matchAll(/^\s*"[^"]+"\s*=\s*\["(\w+)",\s*(.*)\]\s*$/gm)) {
    if (STRIPE.test(entry[2]!)) found.push(`${entry[1]} (secret_readers)`);
  }
  for (const grant of resources(source).filter((r) => isGrant(r.type))) {
    const member = /^\s*member\s*=\s*(.*)$/m.exec(grant.body)?.[1] ?? "?";
    const account = /google_service_account\.(\w+)\.email|local\.accounts\[\w*"?(\w+)"?\]/.exec(member);
    const who = account?.[1] ?? account?.[2] ?? member;
    if (grant.name !== "readers" && STRIPE.test(grant.body)) found.push(`${who} (${grant.name})`);
    if (grant.type.startsWith("google_project_iam") && /roles\/secretmanager\./.test(grant.body)) found.push(`${who} (${grant.name})`);
  }
  return found;
}

/** The lines outside the payments_on switch that name a Stripe setting. */
function settingsOutsideSwitch(source: string): string[] {
  const start = source.search(/^\s*payment_secrets\s*=\s*var\.payments_on \? \{$/m);
  const end = start < 0 ? -1 : source.indexOf("} : {}", start);
  const inside = (index: number) => start >= 0 && index > start && index < end;
  return [...source.matchAll(/^.*\bSTRIPE_(SECRET_KEY|WEBHOOK_SECRET)\b.*$/gm)].filter((match) => !inside(match.index!)).map((match) => match[0].trim());
}

describe("Stripe's secrets", () => {
  test("M4d-9, K-04: both secrets are made with the placeholder as their first version, and the builder adds the real value", () => {
    const builder = /builder_secrets\s*=\s*\[(.*)\]/.exec(MODULE)?.[1] ?? expect.fail("No builder_secrets");
    for (const secret of STRIPE_SECRETS) expect(builder).toContain(`"${secret}"`);

    const placeholder = block(MODULE, 'resource "google_secret_manager_secret_version" "builder_placeholder"');
    expect(placeholder).toMatch(/for_each\s*=\s*toset\(local\.builder_secrets\)/);
    expect(placeholder).toMatch(/secret_data\s*=\s*"not-set-yet"/);
    expect(placeholder).toMatch(/ignore_changes\s*=\s*\[secret_data, enabled\]/);
  });

  test("M4d-9, K-04: only the service's account may read them, not the runner's, the tasks', the migrations', or the deploy's", () => {
    const readers = stripeReaders(MODULE);

    expect(readers).toEqual(["service (secret_readers)", "service (secret_readers)"]);
    expect(MODULE).toMatch(/"service\/stripe-secret-key"\s*=\s*\["service", google_secret_manager_secret\.builder\["stripe-secret-key"\]\.id\]/);
    expect(MODULE).toMatch(/"service\/stripe-webhook-secret"\s*=\s*\["service", google_secret_manager_secret\.builder\["stripe-webhook-secret"\]\.id\]/);
    expect(MODULE).toMatch(/account_id\s*=\s*"steelman-service"/);
  });

  test("M4d-9, K-04: the reader check finds a planted grant to the runner's account, directly, through secret_readers, or project-wide", () => {
    const planted = `
locals {
  secret_readers = {
    "service/stripe-secret-key" = ["service", google_secret_manager_secret.builder["stripe-secret-key"].id]
    "runner/stripe-secret-key"  = ["runner", google_secret_manager_secret.builder["stripe-secret-key"].id]
  }
}

resource "google_secret_manager_secret_iam_member" "runner_reads_webhook" {
  secret_id = google_secret_manager_secret.builder["stripe-webhook-secret"].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:\${google_service_account.runner.email}"
}

resource "google_project_iam_member" "runner_reads_everything" {
  project = var.project_id
  role    = "roles/secretmanager.secretAccessor"
  member  = "serviceAccount:\${google_service_account.runner.email}"
}
`;

    expect(stripeReaders(planted)).toEqual(["service (secret_readers)", "runner (secret_readers)", "runner (runner_reads_webhook)", "runner (runner_reads_everything)"]);
  });
});

describe("the payments_on switch", () => {
  test("M4d-9, K-04: payments_on is a bool that is off unless a root turns it on", () => {
    const variable = block(VARIABLES, 'variable "payments_on"');

    expect(variable).toMatch(/^\s*type\s*=\s*bool\s*$/m);
    expect(variable).toMatch(/^\s*default\s*=\s*false\s*$/m);
  });

  test("M4d-9, K-04: the service gets the two settings only under payments_on, and from the two secrets", () => {
    const start = MODULE.search(/^\s*payment_secrets\s*=\s*var\.payments_on \? \{$/m);
    expect(start).toBeGreaterThan(0);
    const switched = MODULE.slice(start, MODULE.indexOf("} : {}", start));

    expect(switched).toMatch(/STRIPE_SECRET_KEY\s*=\s*google_secret_manager_secret\.builder\["stripe-secret-key"\]\.secret_id/);
    expect(switched).toMatch(/STRIPE_WEBHOOK_SECRET\s*=\s*google_secret_manager_secret\.builder\["stripe-webhook-secret"\]\.secret_id/);
    expect(settingsOutsideSwitch(MODULE)).toEqual([]);
    // The switch reaches the main service's settings, and nothing else uses them.
    expect(MODULE).toMatch(/service_secrets = merge\(\{[\s\S]*?\}, local\.payment_secrets\)/);
    expect(MODULE.match(/local\.payment_secrets\b/g)).toHaveLength(1);
    expect(MODULE.match(/for_each = local\.service_secrets\b/g)).toHaveLength(1);
    expect(block(MODULE, 'resource "google_cloud_run_v2_service" "app"')).toContain("for_each = local.service_secrets");
    for (const other of ["google_cloud_run_v2_service\" \"runner", "google_cloud_run_v2_job\" \"migrate", "google_cloud_run_v2_job\" \"daily", "google_cloud_run_v2_job\" \"operator"]) {
      expect(block(MODULE, `resource "${other}"`)).not.toMatch(/STRIPE_|stripe-|service_secrets/);
    }
  });

  test("M4d-9, K-04: the switch check finds a planted setting given without payments_on", () => {
    const planted = `
locals {
  payment_secrets = var.payments_on ? {
    STRIPE_SECRET_KEY     = google_secret_manager_secret.builder["stripe-secret-key"].secret_id
  } : {}
  always = {
    STRIPE_WEBHOOK_SECRET = google_secret_manager_secret.builder["stripe-webhook-secret"].secret_id
  }
}
`;

    expect(settingsOutsideSwitch(planted)).toEqual(['STRIPE_WEBHOOK_SECRET = google_secret_manager_secret.builder["stripe-webhook-secret"].secret_id']);
  });

  test("M4d-9, K-04: staging passes payments_on = true, and production passes it false and never true", () => {
    const [staging, production] = ROOTS;
    expect(staging!.terraform, staging!.name).toMatch(/^\s*payments_on\s*=\s*true\b/m);
    expect(production!.terraform, production!.name).toMatch(/^\s*payments_on\s*=\s*false\b/m);
    expect(production!.terraform, production!.name).not.toMatch(/payments_on\s*=\s*true/);
  });
});

describe("the alert and the keys", () => {
  test("M4d-9, K-04: a log alert names stripe_webhook_refused and credit_refund_failed", () => {
    const alerts = block(MODULE, "ai_log_alerts =");
    const policy = block(MODULE, 'resource "google_monitoring_alert_policy" "ai_log"');

    for (const event of ["stripe_webhook_refused", "credit_refund_failed"]) expect(alerts).toMatch(new RegExp(`^\\s*${event}\\s*=\\s*"`, "m"));
    expect(policy).toMatch(/for_each\s*=\s*local\.ai_log_alerts/);
    expect(policy).toContain('filter = "jsonPayload.event=\\"${each.key}\\""');
    expect(policy).toContain("notification_channels = [google_monitoring_notification_channel.email.id]");
  });

  test("K-04: a log alert names a webhook that failed and a payment the webhook missed", () => {
    const alerts = block(MODULE, "ai_log_alerts =");

    for (const event of ["stripe_webhook_failed", "stripe_payment_recovered"]) expect(alerts).toMatch(new RegExp(`^\\s*${event}\\s*=\\s*"`, "m"));
  });

  test("M4d-6, K-04: the refund alerts name every refund alert line, and no alert's name says Stripe refused a refund", () => {
    const alerts = block(MODULE, "ai_log_alerts =");

    for (const event of ["credit_refund_failed", "credit_refund_unanswered", "credit_refund_after_deletion"]) expect(alerts).toMatch(new RegExp(`^\\s*${event}\\s*=\\s*"`, "m"));
    expect(alerts).not.toMatch(/refused a refund/i);
  });

  test("M4d-9, K-04: no output, variable default, or other Terraform file holds a key-shaped value", () => {
    const keyShaped = /\b(sk|rk|pk)_(test|live)_|\bwhsec_/;
    const outputs = [OUTPUTS, ...ROOTS.map((root) => root.terraform)].flatMap((source) => [...source.matchAll(/^output "(\w+)"/gm)].map((match) => block(source, `output "${match[1]!}"`)));
    const defaults = [...VARIABLES.matchAll(/^variable "(\w+)"/gm)].map((match) => block(VARIABLES, `variable "${match[1]!}"`)).map((body) => /^\s*default\s*=.*$/m.exec(body)?.[0] ?? "");

    expect(outputs.length).toBeGreaterThan(0);
    for (const output of outputs) expect(output).not.toMatch(keyShaped);
    for (const value of defaults) expect(value).not.toMatch(keyShaped);
    const files = ["modules/steelman", "staging", "production"].flatMap((folder) => readdirSync(join(ROOT, "infra", folder)).filter((file) => /\.tf$|\.tfvars\.example$/.test(file)).map((file) => `infra/${folder}/${file}`));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) expect(read(file), file).not.toMatch(keyShaped);
    for (const settings of SETTINGS) expect(MODULE).not.toMatch(new RegExp(`${settings}\\s*=\\s*"`));
  });
});
