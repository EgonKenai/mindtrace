import { describe, expect, it, vi } from "vitest";
import {
  createOfflineDiagnosticClient,
  runFirestoreDiagnostic,
  type DiagnosticClient,
  type DiagnosticDocument,
  type DiagnosticEvent,
} from "../../scripts/firestore-diagnostic-runner";

function fixture(change: (doc: DiagnosticDocument) => void = () => {}) {
  const base = createOfflineDiagnosticClient();
  const calls: string[] = [];
  const client: DiagnosticClient = {
    doc(path) {
      calls.push(path);
      const doc = base.doc(path);
      change(doc);
      return doc;
    },
  };
  const log = vi.fn<(event: DiagnosticEvent) => void>();
  return { client, log, calls };
}
const limits = { stepMs: 10, mainMs: 100, cleanupMs: 60 };

describe("isolated Firestore diagnostic", () => {
  it("completes CRUD, verifies deletion and uses one random isolated document", async () => {
    const test = fixture();
    const result = await runFirestoreDiagnostic(test.client, test.log);
    expect(result).toMatchObject({
      passed: true,
      cleanup: "cleanup_confirmed",
    });
    expect(test.calls).toEqual([`_mindtraceDiagnostics/${result.testId}`]);
    expect(result.testId).toMatch(/^[0-9a-f]{8}-[0-9a-f-]{27}$/);
    expect(test.log.mock.calls.map(([event]) => event.stage)).toEqual([
      "creating",
      "reading_created",
      "updating",
      "reading_updated",
      "cleanup_started",
      "deleting",
      "verifying_absent",
      "cleanup_confirmed",
      "success",
    ]);
  });
  it("cleans up after a read failure", async () => {
    const test = fixture((doc) => {
      const get = doc.get;
      doc.get = vi
        .fn()
        .mockRejectedValueOnce({ code: 14 })
        .mockImplementation(get);
    });
    expect(await runFirestoreDiagnostic(test.client, test.log)).toMatchObject({
      passed: false,
      cleanup: "cleanup_confirmed",
    });
    expect(
      test.log.mock.calls.some(
        ([event]) => event.errorCategory === "unavailable",
      ),
    ).toBe(true);
  });
  it("marks failed writes uncertain even when best-effort deletion succeeds", async () => {
    const test = fixture((doc) => {
      doc.update = async () => {
        throw { code: 7 };
      };
    });
    expect(await runFirestoreDiagnostic(test.client, test.log)).toMatchObject({
      passed: false,
      cleanup: "cleanup_unconfirmed",
    });
    expect(
      test.log.mock.calls.some(
        ([event]) => event.errorCategory === "permission_denied",
      ),
    ).toBe(true);
  });
  it("never assumes a timed-out create was cancelled", async () => {
    const test = fixture((doc) => {
      doc.create = () => new Promise(() => {});
    });
    expect(
      await runFirestoreDiagnostic(test.client, test.log, limits),
    ).toMatchObject({ passed: false, cleanup: "cleanup_unconfirmed" });
    expect(test.log.mock.calls.some(([event]) => event.statusCode === 4)).toBe(
      true,
    );
  });
  it("waits for late acknowledged creation before deleting", async () => {
    const test = fixture((doc) => {
      const create = doc.create;
      doc.create = async (data) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        await create(data);
      };
    });
    expect(
      await runFirestoreDiagnostic(test.client, test.log, {
        ...limits,
        cleanupMs: 100,
        stepMs: 15,
      }),
    ).toMatchObject({ passed: false, cleanup: "cleanup_confirmed" });
  });
  it("reports delete and final-read failures as unconfirmed", async () => {
    for (const failure of ["delete", "verify"] as const) {
      const test = fixture((doc) => {
        if (failure === "delete")
          doc.delete = async () => {
            throw { code: 7 };
          };
        else {
          const get = doc.get;
          let reads = 0;
          doc.get = async () => {
            if (++reads === 3) throw { code: 14 };
            return get();
          };
        }
      });
      expect(await runFirestoreDiagnostic(test.client, test.log)).toMatchObject(
        { passed: false, cleanup: "cleanup_unconfirmed" },
      );
    }
  });
  it("does not delete a collision with different ownership markers", async () => {
    const remove = vi.fn();
    const test = fixture((doc) => {
      doc.create = async () => {
        throw { code: 6 };
      };
      doc.get = async () => ({
        exists: true,
        data: () => ({ testId: "unrelated", marker: "unrelated" }),
      });
      doc.delete = remove;
    });
    expect(await runFirestoreDiagnostic(test.client, test.log)).toMatchObject({
      cleanup: "cleanup_unconfirmed",
    });
    expect(remove).not.toHaveBeenCalled();
  });
  it("logs only a fixed metadata whitelist and ignores raw error fields", async () => {
    const test = fixture((doc) => {
      doc.update = async () => {
        throw {
          code: 999,
          message: "PRIVATE_KEY private-user-data",
          details: "raw response",
        };
      };
    });
    await runFirestoreDiagnostic(test.client, test.log);
    for (const [event] of test.log.mock.calls) {
      expect(Object.keys(event).sort()).toEqual(
        ["stage", "testId", "elapsedMs", "errorCategory", "statusCode"].sort(),
      );
      expect(event.elapsedMs).toBeGreaterThanOrEqual(0);
    }
    expect(JSON.stringify(test.log.mock.calls)).not.toMatch(
      /PRIVATE_KEY|private-user-data|raw response/,
    );
    expect(
      test.log.mock.calls.some(
        ([event]) =>
          event.errorCategory === "operation_failed" &&
          event.statusCode === null,
      ),
    ).toBe(true);
  });
});
