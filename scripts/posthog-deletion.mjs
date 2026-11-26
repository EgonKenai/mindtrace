import fs from "node:fs";
import { z } from "zod";
import { deriveDistinctId } from "../src/features/analytics/receipt.ts";
import { deletionScope, MockDeletionOperation } from "./analytics-deletion.ts";

try {
  const args = process.argv.slice(2);
  const flags = new Map();
  for (let i = 0; i < args.length; i += 2) {
    if (
      !["--receipt", "--mock-fixture", "--confirm"].includes(args[i]) ||
      !args[i + 1] ||
      flags.has(args[i])
    )
      throw new Error("INVALID_ARGUMENTS");
    flags.set(args[i], args[i + 1]);
  }
  function readFile(file) {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 2048) throw new Error("INVALID_FILE");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  const scope = deletionScope(
    await deriveDistinctId(readFile(flags.get("--receipt"))),
  );
  if (flags.has("--mock-fixture")) {
    const fixture = z
      .object({
        count: z.number().int().nonnegative(),
        statuses: z.array(z.string()).min(1).max(10),
      })
      .strict()
      .parse(readFile(flags.get("--mock-fixture")));
    const id = "00000000-0000-4000-8000-000000000001";
    let index = 0;
    const operation = new MockDeletionOperation(scope, async (method, path) => {
      if (path.endsWith("preview/")) return { count: fixture.count };
      if (method === "POST") return { id, status: "draft" };
      return {
        id,
        status:
          fixture.statuses[Math.min(index++, fixture.statuses.length - 1)],
      };
    });
    process.stdout.write(JSON.stringify(await operation.preview()) + "\n");
    if (flags.has("--confirm")) {
      process.stdout.write(
        JSON.stringify(await operation.submit(flags.get("--confirm"))) + "\n",
      );
      for (const unused of fixture.statuses) {
        void unused;
        process.stdout.write(JSON.stringify(await operation.status()) + "\n");
      }
    }
  } else {
    if (flags.has("--confirm")) throw new Error("NO_LIVE_MODE");
    process.stdout.write(
      JSON.stringify({ mode: "offline-dry-run", ...scope }, null, 2) + "\n",
    );
  }
} catch {
  process.stderr.write(
    "Offline verification failed. Check inputs. No real network operation performed.\n",
  );
  process.exitCode = 1;
}
