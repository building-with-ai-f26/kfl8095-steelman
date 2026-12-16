import { expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { addAccount } from "../support/board.ts";
import { createTestDatabase } from "../support/database.ts";

// The two email choices on the account (L-07, M-07, M3e-5): both on by
// default, so an account made before the migration reads on too.

const ids = createSeededIds(3910);

test("L-07, M-01: the migration applies as an upgrade, and an account from before it reads both choices on", async () => {
  const upgrade = await createTestDatabase("email_choices_upgrade");
  try {
    const before = migrationNames().filter((name) => name < "0034");
    await migrate(upgrade.url, { to: before.at(-1)! });
    const lin = await addAccount(upgrade.client, ids, "lin", { confirmed: true });

    const { applied } = await migrate(upgrade.url, { to: "0034_email_choices" });

    expect(applied).toEqual(["0034_email_choices"]);
    expect((await upgrade.client.query("select email_replies, email_closing from account where id = $1", [lin])).rows).toEqual([{ email_replies: true, email_closing: true }]);
  } finally {
    await upgrade.drop();
  }
});
