import { createRequire } from "node:module";
import fs from "node:fs";
import { describe, it, expect } from "vitest";
const require = createRequire(import.meta.url);
const {
  launch,
  launchFailure,
} = require("../../scripts/china-browser-diagnostics.cjs");
describe("offline browser launch diagnostics", () => {
  it.each([
    [
      { message: "Executable does not exist PRIVATE" },
      "browser_executable_missing",
    ],
    [{ code: "EACCES", message: "PRIVATE" }, "browser_permission_denied"],
    [{ name: "TimeoutError", message: "PRIVATE" }, "browser_launch_timeout"],
    [
      { message: "process did exit: exitCode=9 PRIVATE" },
      "browser_process_exited",
    ],
    [
      { message: "missing libraries PRIVATE" },
      "browser_runtime_dependency_missing",
    ],
    [{ message: "mkdtemp EACCES PRIVATE" }, "browser_temp_directory_failed"],
    [{ message: "PRIVATE" }, "browser_launch_other"],
  ])("classifies synthetic launch error safely", async (error, kind) => {
    const records: Record<string, unknown>[] = [];
    await expect(
      launch(
        {
          launch: async (options: Record<string, unknown>) => {
            expect(options.channel).toBe("chrome");
            expect(options.timeout).toBe(30000);
            throw error;
          },
        },
        (r: Record<string, unknown>) => records.push(r),
      ),
    ).rejects.toThrow("BROWSER_START_FAILED");
    expect(records.at(-1)?.errorCategory).toBe(kind);
    expect(records.at(-1)?.browserStarted).toBe(false);
    expect(JSON.stringify(records)).not.toContain("PRIVATE");
  });
  it("uses only actual numeric process exit evidence", () => {
    expect(
      launchFailure({ message: "process did exit: exitCode=9" }).exitCode,
    ).toBe(9);
    expect(launchFailure({ message: "PRIVATE" }).exitCode).toBeNull();
  });
  it("records successful mock launch without creating a browser", async () => {
    const browser = { fictional: true };
    const records: Record<string, unknown>[] = [];
    expect(
      await launch(
        { launch: async () => browser },
        (r: Record<string, unknown>) => records.push(r),
      ),
    ).toBe(browser);
    expect(records.at(-1)?.browserStarted).toBe(true);
  });
  it("saves nonzero child records before throwing and retains V2 parent binding", () => {
    const ps = fs.readFileSync("scripts/run-postgres-feedback-v2.ps1", "utf8");
    expect(ps.indexOf("$result.nodePhases+=")).toBeLessThan(
      ps.indexOf("if($execution.Failure){throw $execution.Failure}"),
    );
    expect(ps).toContain("$browserProof.parentRun -cne $run");
    const browser = fs.readFileSync("scripts/run-china-browser.cjs", "utf8");
    expect(browser).toContain("parentRun:");
    expect(browser).toContain("MINDTRACE_PG_PARENT_RUN");
    expect(browser).toContain("cleanupFailures");
    const boot = fs.readFileSync("scripts/postgres-v2-bootstrap.cjs", "utf8");
    expect(boot).toContain('executionStage = "browser_result"');
  });
});
