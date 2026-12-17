import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// The AI job runner, its queue, and their accounts (M4c-6 in plans/build-plan.md;
// K-02; draft decision record plans/decisions/010-runner-and-fetcher.md). The
// runner is a private Cloud Run service that only Cloud Tasks may call, as the
// tasks account. Its ceilings are what the Terraform sets: at most two
// instances, a 30-minute request, and four requests at a time. The queue tries
// a task at most three times, with no time limit on retries, since Cloud
// Tasks stops only once both its count and its duration are reached. Read from the Terraform as written, so a change
// that loosens one fails here and has to be argued for. Nothing here proves
// what Google holds: that is checked on staging after the apply.

const ROOT = join(import.meta.dirname, "..", "..");
const MODULE = readFileSync(join(ROOT, "infra/modules/steelman/main.tf"), "utf8");
const VARIABLES = readFileSync(join(ROOT, "infra/modules/steelman/variables.tf"), "utf8");
const ENVIRONMENTS = ["staging", "production"].map((name) => ({
  name,
  terraform: readFileSync(join(ROOT, "infra", name, "main.tf"), "utf8"),
}));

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

function resource(type: string, name: string): string {
  return block(MODULE, `resource "${type}" "${name}"`);
}

/** Every Terraform resource in the module, by type and name, with its body. */
function resources(): { type: string; name: string; body: string }[] {
  return [...MODULE.matchAll(/^resource "(\w+)" "(\w+)" \{/gm)].map((match) => ({ type: match[1]!, name: match[2]!, body: resource(match[1]!, match[2]!) }));
}

const isGrant = (type: string) => /_iam_(member|binding|policy)$/.test(type);
// A grant names the runner by its resource, or by the service's name as a string.
const RUNNER = /google_cloud_run_v2_service\.runner\b|"steelman-runner"|"\$\{local\.name\}-runner"/;
const EVERYONE = /allUsers|allAuthenticatedUsers/;

// A role that would let its member add tasks, or act as or sign for another account.
const RISKY_ROLE = /roles\/cloudtasks\.|roles\/iam\.serviceAccountUser|roles\/iam\.serviceAccountTokenCreator/;
const RUNNER_ACCOUNT = /google_service_account\.runner\b|steelman-runner/;

/**
 * The names of the grants in this Terraform that give the runner's account a risky role: grants whose member (or
 * members) names the runner's account, directly or through a for_each map that names it, and any risky grant that
 * reads local.accounts, which holds the runner's account. A grant on the runner's account to another member gives
 * the runner nothing, so it isn't one.
 */
function runnerGrantedRisky(source: string): string[] {
  const grants = [...source.matchAll(/^resource "(\w+)" "(\w+)" \{/gm)].map((match) => ({ type: match[1]!, name: match[2]!, body: block(source, `resource "${match[1]!}" "${match[2]!}"`) }));
  return grants
    .filter((grant) => isGrant(grant.type) && RISKY_ROLE.test(grant.body))
    .filter((grant) => {
      if (/local\.accounts/.test(grant.body)) return true;
      const members = [...grant.body.matchAll(/^\s*members?\s*=\s*(\[[\s\S]*?\]|.*)$/gm)].map((match) => match[1]!).join("\n");
      if (RUNNER_ACCOUNT.test(members)) return true;
      const forEach = /^\s*for_each\s*=\s*(\{[^}]*\}|.*)$/m.exec(grant.body)?.[1] ?? "";
      return /\beach\./.test(members) && RUNNER_ACCOUNT.test(forEach);
    })
    .map((grant) => grant.name);
}

describe("the runner's ceilings", () => {
  test("M4c-6, K-02: the runner runs at most two instances, from a variable that neither environment overrides", () => {
    const runner = resource("google_cloud_run_v2_service", "runner");

    expect(runner).toMatch(/^\s*max_instance_count\s*=\s*var\.runner_max_instances\s*$/m);
    expect(block(VARIABLES, 'variable "runner_max_instances"')).toMatch(/^\s*default\s*=\s*2\s*$/m);
    for (const environment of ENVIRONMENTS) {
      expect(environment.terraform, environment.name).toContain('source = "../modules/steelman"');
      expect(environment.terraform, environment.name).not.toMatch(/\brunner_max_instances\b/);
    }
  });

  test("M4c-6, K-02: a request to the runner lasts at most 30 minutes, and an instance takes 4 at a time", () => {
    const runner = resource("google_cloud_run_v2_service", "runner");

    expect(runner).toMatch(/^\s*timeout\s*=\s*"1800s"\s*$/m);
    expect(runner).toMatch(/^\s*max_instance_request_concurrency\s*=\s*4\s*$/m);
  });

  test("M4c-6, K-02: the runner declares no start command of its own, and Terraform leaves the deploy's image, command, and args alone", () => {
    const runner = resource("google_cloud_run_v2_service", "runner");
    const ignored = /^\s*ignore_changes\s*=\s*\[.*\]\s*$/m.exec(runner)?.[0] ?? expect.fail("The runner ignores no changes");

    expect(runner).not.toMatch(/^\s*(command|args)\s*=/m);
    expect(runner).toMatch(/^\s*image\s*=\s*local\.placeholder\s*$/m);
    for (const field of ["image", "command", "args"]) expect(ignored).toContain(`template[0].containers[0].${field}`);
  });

  test("M4c-6, M4e-9, K-02: the runner calls the fake model gateway unless ai_model_on is on, and then openrouter", () => {
    expect(resource("google_cloud_run_v2_service", "runner")).toMatch(/name\s*=\s*"AI_GATEWAY"\s*\n\s*value\s*=\s*var\.ai_model_on \? "openrouter" : "fake"\s*$/m);
    expect(block(VARIABLES, 'variable "ai_model_on"')).toMatch(/^\s*default\s*=\s*false\s*$/m);
    for (const environment of ENVIRONMENTS) expect(environment.terraform, environment.name).toMatch(environment.name === "staging" ? /ai_model_on\s*=\s*true/ : /ai_model_on\s*=\s*false/);
  });

  test("M4c-6, K-02: the queue tries a task at most three times", () => {
    expect(resource("google_cloud_tasks_queue", "ai_jobs")).toMatch(/^\s*max_attempts\s*=\s*3\s*$/m);
  });

  test("M4c-6, K-02: the queue sets no time limit on retries, so the count alone ends them, and three tries span about a minute", () => {
    const queue = resource("google_cloud_tasks_queue", "ai_jobs");

    // Cloud Tasks stops retrying only once both the count and the duration are reached, and a duration of 0s has no limit.
    expect(queue).toMatch(/^\s*max_retry_duration\s*=\s*"0s"\s*$/m);
    expect(queue).toMatch(/^\s*min_backoff\s*=\s*"10s"\s*$/m);
    expect(queue).toMatch(/^\s*max_backoff\s*=\s*"60s"\s*$/m);
  });
});

describe("who may call the runner", () => {
  test("M4c-6, K-02: no member lets everyone call the runner, while the open site's member still exists", () => {
    const open = resources().filter((r) => EVERYONE.test(r.body));

    expect(resource("google_cloud_run_v2_service_iam_member", "public")).toMatch(/member\s*=\s*"allUsers"/);
    expect(resource("google_cloud_run_v2_service_iam_member", "public")).toMatch(/google_cloud_run_v2_service\.app\.name/);
    expect(open.map((r) => `${r.type}.${r.name}`)).toEqual(["google_cloud_run_v2_service_iam_member.public"]);
    for (const grant of resources().filter((r) => isGrant(r.type) && RUNNER.test(r.body))) expect(grant.body).not.toMatch(EVERYONE);
  });

  test("M4c-6, K-02: the only account that may call the runner is the tasks account", () => {
    const grants = resources().filter((r) => isGrant(r.type) && RUNNER.test(r.body));

    expect(grants).toHaveLength(1);
    expect(grants[0]!.type).toBe("google_cloud_run_v2_service_iam_member");
    expect(grants[0]!.body).toMatch(/role\s*=\s*"roles\/run\.invoker"/);
    expect(grants[0]!.body).toMatch(/member\s*=\s*"serviceAccount:\$\{google_service_account\.tasks\.email\}"/);
    expect(grants[0]!.body).not.toMatch(/for_each/);
    // No project-wide invoker, which would reach the runner too.
    expect(resources().filter((r) => r.type.startsWith("google_project_iam") && /run\.invoker/.test(r.body))).toEqual([]);
  });
});

describe("what the runner and tasks accounts may do", () => {
  test("M4c-6, K-02: the runner account may not add tasks or act as any other account", () => {
    expect(MODULE).toMatch(/resource "google_service_account" "runner" \{/);
    const risky = resources().filter((r) => RISKY_ROLE.test(r.body));

    expect(risky.length).toBeGreaterThan(0);
    expect(runnerGrantedRisky(MODULE)).toEqual([]);
  });

  test("M4c-6, K-02: the runner-account check finds a planted grant that lets the runner act as an account or add tasks", () => {
    const planted = `
resource "google_service_account_iam_member" "runner_acts_as_service" {
  service_account_id = google_service_account.service.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:\${google_service_account.runner.email}"
}

resource "google_service_account_iam_member" "runner_acts_as_tasks" {
  service_account_id = google_service_account.tasks.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:\${google_service_account.runner.email}"
}

resource "google_cloud_tasks_queue_iam_member" "runner_adds_tasks" {
  name   = google_cloud_tasks_queue.ai_jobs.name
  role   = "roles/cloudtasks.enqueuer"
  member = "serviceAccount:\${google_service_account.runner.email}"
}

resource "google_service_account_iam_member" "through_a_map" {
  for_each           = { runner = google_service_account.runner.email }
  service_account_id = google_service_account.service.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:\${each.value}"
}

resource "google_cloud_tasks_queue_iam_member" "through_the_accounts" {
  name   = google_cloud_tasks_queue.ai_jobs.name
  role   = "roles/cloudtasks.enqueuer"
  member = "serviceAccount:\${local.accounts["runner"]}"
}

# The runner's account is the one acted as here, so this grant gives the runner nothing.
resource "google_service_account_iam_member" "deploy_acts_as" {
  for_each           = { service = google_service_account.service.name, runner = google_service_account.runner.name }
  service_account_id = each.value
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:\${google_service_account.deploy.email}"
}
`;

    expect(runnerGrantedRisky(planted)).toEqual(["runner_acts_as_service", "runner_acts_as_tasks", "runner_adds_tasks", "through_a_map", "through_the_accounts"]);
  });

  test("M4c-6, K-02: the tasks account holds no project role, and its only right is to call the runner", () => {
    expect(MODULE).toMatch(/resource "google_service_account" "tasks" \{/);
    const projectRoles = resources().filter((r) => r.type.startsWith("google_project_iam"));

    expect(projectRoles.length).toBeGreaterThan(0);
    for (const grant of projectRoles) expect(grant.body, `${grant.type}.${grant.name}`).not.toMatch(/google_service_account\.tasks\b|steelman-tasks/);
    const asMember = resources().filter((r) => isGrant(r.type) && /google_service_account\.tasks\.email/.test(r.body));
    expect(asMember.map((r) => `${r.type}.${r.name}`)).toEqual(["google_cloud_run_v2_service_iam_member.tasks_call_runner"]);
  });
});
