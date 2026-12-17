import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// The fetcher, the OpenRouter key, and the switch for the real model, in Terraform (M4e-9 in plans/build-plan.md;
// K-02; plans/decisions/010-runner-and-fetcher.md; plans/ai-buildout.md §4 and §6). The fetcher is the only code of
// ours that opens an address somebody else supplied, so its account holds no right anywhere, only the runner's
// account may call it, and its container gets no secret, no database, and no network connector. The OpenRouter key
// starts as Terraform's placeholder, only the runner's account reads it, and the runner gets it, with the openrouter
// gateway, only when ai_model_on is on, which only staging turns on. Read from the Terraform as written: nothing here
// proves what Google holds, which is checked on staging after the builder's apply.

const ROOT = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const MODULE = read("infra/modules/steelman/main.tf");
const VARIABLES = read("infra/modules/steelman/variables.tf");
const ROOTS = ["staging", "production"].map((name) => ({ name, terraform: read(`infra/${name}/main.tf`) }));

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
const EVERYONE = /allUsers|allAuthenticatedUsers/;
const FETCHER_ACCOUNT = /google_service_account\.fetcher\b|steelman-fetcher@/;
// A grant names the fetcher service by its resource, or by the service's name as a string.
const FETCHER_SERVICE = /google_cloud_run_v2_service\.fetcher\b|"steelman-fetcher"|"\$\{local\.name\}-fetcher"/;

/** The member lines of a grant, and its for_each map when a member reads it. */
function membersOf(body: string): string {
  const members = [...body.matchAll(/^\s*members?\s*=\s*(\[[\s\S]*?\]|.*)$/gm)].map((match) => match[1]!).join("\n");
  const forEach = /\beach\./.test(members) ? (/^\s*for_each\s*=\s*(\{[^}]*\}|.*)$/m.exec(body)?.[1] ?? "") : "";
  return `${members}\n${forEach}`;
}

/**
 * Every right the fetcher's account holds, as the names of the grants that give it: a grant whose member names the
 * account, directly or through a for_each map; a grant whose member reads local.accounts while that map holds the
 * fetcher; and an entry of secret_readers for the fetcher. A grant on the fetcher's account to another member gives
 * the fetcher nothing, so it isn't one.
 */
function fetcherRights(source: string): string[] {
  const accounts = /^\s*accounts\s*=\s*(\{.*\})\s*$/m.exec(source)?.[1] ?? "";
  const fetcherInAccounts = FETCHER_ACCOUNT.test(accounts) || /\bfetcher\s*=/.test(accounts);
  const found = resources(source)
    .filter((r) => isGrant(r.type))
    .filter((r) => FETCHER_ACCOUNT.test(membersOf(r.body)) || (fetcherInAccounts && /local\.accounts/.test(r.body)))
    .map((r) => r.name);
  const readers = /secret_readers = \{([^}]*)\}/.exec(source)?.[1] ?? "";
  for (const entry of readers.matchAll(/^\s*"[^"]+"\s*=\s*\["(\w+)",/gm)) if (entry[1] === "fetcher") found.push("secret_readers");
  return found;
}

/** Who may call the fetcher: the member of each grant on the fetcher service, and of any project-wide invoker grant. */
function fetcherCallers(source: string): string[] {
  return resources(source)
    .filter((r) => isGrant(r.type))
    .filter((r) => FETCHER_SERVICE.test(r.body) || (r.type.startsWith("google_project_iam") && /roles\/run\.(invoker|admin)|roles\/(owner|editor)"/.test(r.body)))
    .map((r) => `${membersOf(r.body).trim().replace(/^"|"$/g, "")} (${r.name})`);
}

/** What the fetcher's container must not have, by name: secrets, the database, its volume, or a network connector. */
function containerFaults(service: string): string[] {
  const faults: string[] = [];
  if (/value_source|secret_key_ref/.test(service)) faults.push("a secret");
  if (/DATABASE_URL/.test(service)) faults.push("DATABASE_URL");
  if (/cloud_sql_instance|volume_mounts|\bvolumes\b/.test(service)) faults.push("the Cloud SQL volume");
  if (/vpc_access|network_interfaces|\bconnector\b|\begress\b/.test(service)) faults.push("a network connector");
  const names = [...service.matchAll(/^\s*name\s*=\s*"([A-Z_]+)"\s*$/gm)].map((match) => match[1]!);
  if (/dynamic "env"/.test(service) || names.join() !== "APP_ENVIRONMENT") faults.push(`the settings ${names.join(", ") || "none"}`);
  return faults;
}

/**
 * Every account that may read the OpenRouter key, with where the right comes from: an entry of secret_readers that
 * names the key, any other grant that names it, and any project-wide Secret Manager role, which reads every secret.
 */
function keyReaders(source: string): string[] {
  const found: string[] = [];
  const readers = /secret_readers = \{([^}]*)\}/.exec(source)?.[1] ?? "";
  for (const entry of readers.matchAll(/^\s*"[^"]+"\s*=\s*\["(\w+)",\s*(.*)\]\s*$/gm)) {
    if (/openrouter-api-key/.test(entry[2]!)) found.push(`${entry[1]} (secret_readers)`);
  }
  for (const grant of resources(source).filter((r) => isGrant(r.type))) {
    const member = /^\s*member\s*=\s*(.*)$/m.exec(grant.body)?.[1] ?? "?";
    const account = /google_service_account\.(\w+)\.email|local\.accounts\[\w*"?(\w+)"?\]/.exec(member);
    const who = account?.[1] ?? account?.[2] ?? member;
    if (grant.name !== "readers" && /openrouter-api-key/.test(grant.body)) found.push(`${who} (${grant.name})`);
    if (grant.type.startsWith("google_project_iam") && /roles\/secretmanager\./.test(grant.body)) found.push(`${who} (${grant.name})`);
  }
  return found;
}

/** The text inside the ai_model_on switch, from `model_secrets = var.ai_model_on ? {` to its `} : {}`. */
function modelSwitch(source: string): { start: number; end: number } {
  const start = source.search(/^\s*model_secrets\s*=\s*var\.ai_model_on \? \{$/m);
  return { start, end: start < 0 ? -1 : source.indexOf("} : {}", start) };
}

/**
 * The lines that give the runner the real model without ai_model_on: a line naming OPENROUTER_API_KEY outside the
 * switch, and a line that writes "openrouter" without asking var.ai_model_on on the same line.
 */
function modelOutsideSwitch(source: string): string[] {
  const { start, end } = modelSwitch(source);
  const inside = (index: number) => start >= 0 && index > start && index < end;
  const key = [...source.matchAll(/^.*\bOPENROUTER_API_KEY\b.*$/gm)].filter((match) => !inside(match.index!) && !match[0].trim().startsWith("#"));
  const gateway = [...source.matchAll(/^.*"openrouter".*$/gm)].filter((match) => !/var\.ai_model_on \?/.test(match[0]) && !match[0].trim().startsWith("#"));
  return [...key, ...gateway].map((match) => match[0].trim());
}

describe("the fetcher's account", () => {
  test("M4e-9, K-02: the fetcher's account exists and holds no role: no grant anywhere names it as its member", () => {
    expect(block(MODULE, 'resource "google_service_account" "fetcher"')).toMatch(/account_id\s*=\s*"steelman-fetcher"/);
    expect(resources(MODULE).filter((r) => isGrant(r.type)).length).toBeGreaterThan(10);

    expect(fetcherRights(MODULE)).toEqual([]);
    // No project role, by any route.
    for (const grant of resources(MODULE).filter((r) => r.type.startsWith("google_project_iam"))) expect(grant.body, grant.name).not.toMatch(FETCHER_ACCOUNT);
    // The fetcher's service runs as it.
    expect(block(MODULE, 'resource "google_cloud_run_v2_service" "fetcher"')).toMatch(/^\s*service_account\s*=\s*google_service_account\.fetcher\.email\s*$/m);
  });

  test("M4e-9, K-02: the account check finds a planted right, directly, through a map, through the accounts, or as a secret reader", () => {
    const planted = `
locals {
  secret_readers = {
    "service/database-url" = ["service", google_secret_manager_secret.made["database-url"].id]
    "fetcher/database-url" = ["fetcher", google_secret_manager_secret.made["database-url"].id]
  }
  accounts = { service = google_service_account.service.email, fetcher = google_service_account.fetcher.email }
}

resource "google_project_iam_member" "fetcher_sql" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:\${google_service_account.fetcher.email}"
}

resource "google_project_iam_member" "through_a_map" {
  for_each = { service = google_service_account.service.email, fetcher = google_service_account.fetcher.email }
  project  = var.project_id
  role     = "roles/logging.logWriter"
  member   = "serviceAccount:\${each.value}"
}

resource "google_secret_manager_secret_iam_member" "readers" {
  for_each  = local.secret_readers
  secret_id = each.value[1]
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:\${local.accounts[each.value[0]]}"
}

resource "google_cloud_run_v2_service_iam_member" "fetcher_calls_runner" {
  name   = google_cloud_run_v2_service.runner.name
  role   = "roles/run.invoker"
  member = "serviceAccount:steelman-fetcher@steelman-staging.iam.gserviceaccount.com"
}

# The fetcher's account is the one acted as here, so this grant gives the fetcher nothing.
resource "google_service_account_iam_member" "deploy_acts_as" {
  for_each           = { service = google_service_account.service.name, fetcher = google_service_account.fetcher.name }
  service_account_id = each.value
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:\${google_service_account.deploy.email}"
}
`;

    expect(fetcherRights(planted)).toEqual(["fetcher_sql", "through_a_map", "readers", "fetcher_calls_runner", "secret_readers"]);
  });
});

describe("who may call the fetcher", () => {
  test("M4e-9, K-02: only the runner's account may call the fetcher, and no member lets everyone", () => {
    expect(fetcherCallers(MODULE)).toEqual(["serviceAccount:${google_service_account.runner.email} (runner_calls_fetcher)"]);
    const grant = block(MODULE, 'resource "google_cloud_run_v2_service_iam_member" "runner_calls_fetcher"');
    expect(grant).toMatch(/^\s*name\s*=\s*google_cloud_run_v2_service\.fetcher\.name\s*$/m);
    expect(grant).toMatch(/^\s*role\s*=\s*"roles\/run\.invoker"\s*$/m);
    expect(grant).not.toMatch(/for_each/);
    // Only the open site lets everyone in.
    expect(resources(MODULE).filter((r) => EVERYONE.test(r.body)).map((r) => r.name)).toEqual(["public"]);
    expect(block(MODULE, 'resource "google_cloud_run_v2_service_iam_member" "public"')).toMatch(/google_cloud_run_v2_service\.app\.name/);
  });

  test("M4e-9, K-02: the caller check finds a planted open door, a second caller, or a project-wide invoker", () => {
    const planted = `
resource "google_cloud_run_v2_service_iam_member" "runner_calls_fetcher" {
  name   = google_cloud_run_v2_service.fetcher.name
  role   = "roles/run.invoker"
  member = "serviceAccount:\${google_service_account.runner.email}"
}

resource "google_cloud_run_v2_service_iam_member" "open_fetcher" {
  name   = "\${local.name}-fetcher"
  role   = "roles/run.invoker"
  member = "allUsers"
}

resource "google_cloud_run_v2_service_iam_member" "service_calls_fetcher" {
  name   = google_cloud_run_v2_service.fetcher.name
  role   = "roles/run.invoker"
  member = "serviceAccount:\${google_service_account.service.email}"
}

resource "google_project_iam_member" "tasks_call_everything" {
  project = var.project_id
  role    = "roles/run.invoker"
  member  = "serviceAccount:\${google_service_account.tasks.email}"
}
`;

    expect(fetcherCallers(planted)).toEqual([
      "serviceAccount:${google_service_account.runner.email} (runner_calls_fetcher)",
      "allUsers (open_fetcher)",
      "serviceAccount:${google_service_account.service.email} (service_calls_fetcher)",
      "serviceAccount:${google_service_account.tasks.email} (tasks_call_everything)",
    ]);
  });

  test("M4e-9, K-02: the runner gets the fetcher's address as AI_FETCHER_URL, and the main service doesn't", () => {
    expect(block(MODULE, 'resource "google_cloud_run_v2_service" "runner"')).toMatch(/name\s*=\s*"AI_FETCHER_URL"\s*\n\s*value\s*=\s*google_cloud_run_v2_service\.fetcher\.uri/);
    expect(MODULE.match(/AI_FETCHER_URL/g)).toHaveLength(1);
  });
});

describe("the fetcher's container", () => {
  test("M4e-9, K-02: the fetcher's container has no secret, no DATABASE_URL, no Cloud SQL volume, and no network connector, and APP_ENVIRONMENT is its only setting", () => {
    const fetcher = block(MODULE, 'resource "google_cloud_run_v2_service" "fetcher"');

    expect(fetcher).toMatch(/^\s*name\s*=\s*"\$\{local\.name\}-fetcher"\s*$/m);
    expect(containerFaults(fetcher)).toEqual([]);
    expect(fetcher).toMatch(/name\s*=\s*"APP_ENVIRONMENT"\s*\n\s*value\s*=\s*var\.environment/);
    // It waits for nothing that hands it a secret or the database.
    expect(/depends_on\s*=\s*\[(.*)\]/.exec(fetcher)?.[1] ?? "").not.toMatch(/secret|sql/);
  });

  test("M4e-9, K-02: the container check finds a planted secret, database, volume, connector, or second setting", () => {
    const planted = `
resource "google_cloud_run_v2_service" "fetcher" {
  template {
    vpc_access {
      connector = "projects/p/locations/r/connectors/c"
      egress    = "ALL_TRAFFIC"
    }
    containers {
      env {
        name  = "APP_ENVIRONMENT"
        value = var.environment
      }
      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.made["database-url"].secret_id
            version = "latest"
          }
        }
      }
      volume_mounts {
        name       = "cloudsql"
        mount_path = "/cloudsql"
      }
    }
    volumes {
      name = "cloudsql"
      cloud_sql_instance {
        instances = [google_sql_database_instance.main.connection_name]
      }
    }
  }
}
`;

    expect(containerFaults(block(planted, 'resource "google_cloud_run_v2_service" "fetcher"'))).toEqual([
      "a secret",
      "DATABASE_URL",
      "the Cloud SQL volume",
      "a network connector",
      "the settings APP_ENVIRONMENT, DATABASE_URL",
    ]);
  });

  test("M4e-9, K-02: the fetcher runs at most two instances, from a variable that neither root overrides", () => {
    const fetcher = block(MODULE, 'resource "google_cloud_run_v2_service" "fetcher"');

    expect(fetcher).toMatch(/^\s*min_instance_count\s*=\s*0\s*$/m);
    expect(fetcher).toMatch(/^\s*max_instance_count\s*=\s*var\.fetcher_max_instances\s*$/m);
    const variable = block(VARIABLES, 'variable "fetcher_max_instances"');
    expect(variable).toMatch(/^\s*type\s*=\s*number\s*$/m);
    expect(variable).toMatch(/^\s*default\s*=\s*2\s*$/m);
    for (const root of ROOTS) {
      expect(root.terraform, root.name).toContain('source = "../modules/steelman"');
      expect(root.terraform, root.name).not.toMatch(/\bfetcher_max_instances\b/);
    }
  });

  test("M4e-9, K-02: a request to the fetcher lasts at most 2 minutes, an instance takes 8 at a time, with 1 CPU and 1 GiB", () => {
    const fetcher = block(MODULE, 'resource "google_cloud_run_v2_service" "fetcher"');

    expect(fetcher).toMatch(/^\s*timeout\s*=\s*"120s"\s*$/m);
    expect(fetcher).toMatch(/^\s*max_instance_request_concurrency\s*=\s*8\s*$/m);
    expect(fetcher).toMatch(/^\s*limits\s*=\s*\{ cpu = "1", memory = "1Gi" \}\s*$/m);
  });

  test("M4e-9, K-02: the fetcher starts on the placeholder with no start command of its own, and Terraform leaves the deploy's image, command, and args alone", () => {
    const fetcher = block(MODULE, 'resource "google_cloud_run_v2_service" "fetcher"');
    const ignored = /^\s*ignore_changes\s*=\s*\[.*\]\s*$/m.exec(fetcher)?.[0] ?? expect.fail("The fetcher ignores no changes");

    expect(fetcher).toMatch(/^\s*image\s*=\s*local\.placeholder\s*$/m);
    expect(fetcher).not.toMatch(/^\s*(command|args)\s*=/m);
    for (const field of ["image", "command", "args"]) expect(ignored).toContain(`template[0].containers[0].${field}`);
  });
});

describe("the OpenRouter key", () => {
  test("M4e-9, K-02: the key's secret starts as the placeholder, and the builder adds the real value", () => {
    const builder = /builder_secrets\s*=\s*\[(.*)\]/.exec(MODULE)?.[1] ?? expect.fail("No builder_secrets");
    expect(builder).toContain('"openrouter-api-key"');

    const placeholder = block(MODULE, 'resource "google_secret_manager_secret_version" "builder_placeholder"');
    expect(placeholder).toMatch(/for_each\s*=\s*toset\(local\.builder_secrets\)/);
    expect(placeholder).toMatch(/secret_data\s*=\s*"not-set-yet"/);
    expect(placeholder).toMatch(/ignore_changes\s*=\s*\[secret_data, enabled\]/);
  });

  test("M4e-9, K-02: only the runner's account reads the key, not the service's, the tasks', the migrations', the deploy's, or the fetcher's", () => {
    expect(keyReaders(MODULE)).toEqual(["runner (secret_readers)"]);
    expect(MODULE).toMatch(/"runner\/openrouter-api-key"\s*=\s*\["runner", google_secret_manager_secret\.builder\["openrouter-api-key"\]\.id\]/);
  });

  test("M4e-9, K-02: the reader check finds a planted reader, through secret_readers, directly, or project-wide", () => {
    const planted = `
locals {
  secret_readers = {
    "runner/openrouter-api-key"  = ["runner", google_secret_manager_secret.builder["openrouter-api-key"].id]
    "service/openrouter-api-key" = ["service", google_secret_manager_secret.builder["openrouter-api-key"].id]
  }
}

resource "google_secret_manager_secret_iam_member" "fetcher_reads_key" {
  secret_id = google_secret_manager_secret.builder["openrouter-api-key"].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:\${google_service_account.fetcher.email}"
}

resource "google_project_iam_member" "deploy_reads_everything" {
  project = var.project_id
  role    = "roles/secretmanager.secretAccessor"
  member  = "serviceAccount:\${google_service_account.deploy.email}"
}
`;

    expect(keyReaders(planted)).toEqual(["runner (secret_readers)", "service (secret_readers)", "fetcher (fetcher_reads_key)", "deploy (deploy_reads_everything)"]);
  });
});

describe("the ai_model_on switch", () => {
  test("M4e-9, K-02: ai_model_on is a bool that is off unless a root turns it on, and only staging does", () => {
    const variable = block(VARIABLES, 'variable "ai_model_on"');

    expect(variable).toMatch(/^\s*type\s*=\s*bool\s*$/m);
    expect(variable).toMatch(/^\s*default\s*=\s*false\s*$/m);
    for (const root of ROOTS) {
      const on = root.name === "staging";
      expect(root.terraform, root.name).toMatch(on ? /^\s*ai_model_on\s*=\s*true\b/m : /^\s*ai_model_on\s*=\s*false\b/m);
      expect(root.terraform, root.name).not.toMatch(on ? /ai_model_on\s*=\s*false/ : /ai_model_on\s*=\s*true/);
    }
  });

  test("M4e-9, K-02: the runner gets the key and the openrouter gateway only under ai_model_on, and nothing else gets the key", () => {
    const { start, end } = modelSwitch(MODULE);
    expect(start).toBeGreaterThan(0);
    expect(MODULE.slice(start, end)).toMatch(/OPENROUTER_API_KEY\s*=\s*google_secret_manager_secret\.builder\["openrouter-api-key"\]\.secret_id/);
    expect(modelOutsideSwitch(MODULE)).toEqual([]);

    // The gateway is fake, or openrouter only when the switch is on.
    const runner = block(MODULE, 'resource "google_cloud_run_v2_service" "runner"');
    const gateway = /name\s*=\s*"AI_GATEWAY"\s*\n\s*value\s*=\s*(.*)$/m.exec(runner)?.[1]?.trim() ?? expect.fail("The runner has no AI_GATEWAY");
    expect(['"fake"', 'var.ai_model_on ? "openrouter" : "fake"']).toContain(gateway);

    // The switch reaches the runner alone.
    expect(MODULE.match(/local\.model_secrets\b/g)).toHaveLength(1);
    expect(runner).toContain("for_each = local.model_secrets");
    for (const other of ['google_cloud_run_v2_service" "app', 'google_cloud_run_v2_service" "fetcher', 'google_cloud_run_v2_job" "migrate', 'google_cloud_run_v2_job" "daily', 'google_cloud_run_v2_job" "operator']) {
      expect(block(MODULE, `resource "${other}"`), other).not.toMatch(/OPENROUTER|openrouter|model_secrets|AI_GATEWAY/);
    }
  });

  test("M4e-9, K-02: the switch check finds a planted key or gateway given without ai_model_on", () => {
    const planted = `
locals {
  model_secrets = var.ai_model_on ? {
    OPENROUTER_API_KEY = google_secret_manager_secret.builder["openrouter-api-key"].secret_id
  } : {}
  always = {
    OPENROUTER_API_KEY = google_secret_manager_secret.builder["openrouter-api-key"].secret_id
  }
}

resource "google_cloud_run_v2_service" "runner" {
  template {
    containers {
      env {
        name  = "AI_GATEWAY"
        value = "openrouter"
      }
    }
  }
}
`;

    expect(modelOutsideSwitch(planted)).toEqual(['OPENROUTER_API_KEY = google_secret_manager_secret.builder["openrouter-api-key"].secret_id', 'value = "openrouter"']);
  });

  test("M4e-9, K-02: no Terraform file holds a value shaped like an OpenRouter key", () => {
    const keyShaped = /sk-or-/;
    const files = ["modules/steelman", "staging", "production"].flatMap((folder) => readdirSync(join(ROOT, "infra", folder)).filter((file) => /\.tf$|\.tfvars\.example$/.test(file)).map((file) => `infra/${folder}/${file}`));

    expect(files.length).toBeGreaterThan(5);
    for (const file of files) expect(read(file), file).not.toMatch(keyShaped);
    expect(MODULE).not.toMatch(/OPENROUTER_API_KEY\s*=\s*"/);
  });
});
