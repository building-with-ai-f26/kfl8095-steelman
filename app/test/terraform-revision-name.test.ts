import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// Terraform must not send back the version name a deploy gave a Cloud Run
// service (M2-13 in plans/build-plan.md; infra/README.md, "Changing it later").
// `gcloud run deploy … --tag candidate` names each new version of the app, and
// Cloud Run keeps that name in the service's template. While Terraform ignored
// `template[0].revision`, it kept the name too and sent it with its next change
// to the service, and Cloud Run answered "Error 409: Revision named '…' with
// different configuration already exists" (November 23 on production, December
// 14 on staging). Read from the Terraform as written, so a change that puts the
// name back fails here. Nothing here proves what Google holds.

const ROOT = join(import.meta.dirname, "..", "..");
const MODULE = readFileSync(join(ROOT, "infra/modules/steelman/main.tf"), "utf8");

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

/** Every Cloud Run service the module declares, by its Terraform name. */
function services(): { name: string; body: string }[] {
  const names = [...MODULE.matchAll(/^resource "google_cloud_run_v2_service" "(\w+)" \{$/gm)].map((match) => match[1]!);
  return names.map((name) => ({ name, body: block(MODULE, `resource "google_cloud_run_v2_service" "${name}"`) }));
}

/** What a service tells Terraform to leave alone. */
function ignored(service: { name: string; body: string }): string[] {
  const list = /^\s*ignore_changes\s*=\s*\[(.*)\]\s*$/m.exec(service.body)?.[1];
  if (list === undefined) expect.fail(`The service ${service.name} has no ignore_changes list on one line.`);
  return list.split(",").map((entry) => entry.trim());
}

describe("Terraform and the version name a deploy gives a service", () => {
  test("M2-13: the module declares the app, the runner, and the fetcher as Cloud Run services", () => {
    expect(services().map((service) => service.name)).toEqual(expect.arrayContaining(["app", "runner", "fetcher"]));
  });

  test("M2-13: no Cloud Run service has Terraform keep the version name the last deploy gave it", () => {
    for (const service of services()) {
      const entries = ignored(service);
      expect(entries, `${service.name} keeps the deploy's version name, which Cloud Run refuses to take twice`).not.toContain("template[0].revision");
      // Ignoring the whole template, or everything, keeps the name as well.
      for (const whole of ["template", "template[0]", "all"]) expect(entries, service.name).not.toContain(whole);
      expect(service.body, `${service.name} ignores everything`).not.toMatch(/^\s*ignore_changes\s*=\s*all\s*$/m);
    }
  });

  test("M2-13: no Cloud Run service gives its versions a fixed name in Terraform, so Cloud Run names the version each change makes", () => {
    for (const service of services()) {
      const template = block(service.body, "  template");
      expect(template, service.name).not.toMatch(/^\s*revision\s*=/m);
    }
  });

  test("M2-13: the app still leaves its image, its traffic, and the two client fields to the deploy", () => {
    const app = services().find((service) => service.name === "app") ?? expect.fail("The module declares no app service");
    for (const entry of ["template[0].containers[0].image", "traffic", "client", "client_version"]) expect(ignored(app)).toContain(entry);
  });
});
