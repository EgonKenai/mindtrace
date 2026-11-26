import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createReceipt,
  deriveDistinctId,
  loadIdentity,
  receiptKey,
  identityKey,
  receiptSchema,
} from "@/features/analytics/receipt";
import {
  deletionScope,
  MockDeletionOperation,
} from "../../scripts/analytics-deletion";
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe("manual deletion receipt", () => {
  it("derives stable project-separated ID without revealing secret", async () => {
    const receipt = createReceipt();
    const id = await deriveDistinctId(receipt);
    expect(id).toMatch(/^mtph1_[a-f0-9]{64}$/);
    expect(id).not.toContain(receipt.secret);
    expect(await deriveDistinctId(receipt)).toBe(id);
    expect(await deriveDistinctId(createReceipt())).not.toBe(id);
    expect(() =>
      receiptSchema.parse({ ...receipt, project: "other" }),
    ).toThrow();
    expect(() =>
      receiptSchema.parse({ ...receipt, uid: "untrusted" }),
    ).toThrow();
  });
  it("saves nothing before consent or after cancellation during digest", async () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => data.set(k, v),
      removeItem: (k: string) => data.delete(k),
    });
    vi.stubGlobal("navigator", {
      locks: {
        request: (_key: string, callback: () => Promise<unknown>) => callback(),
      },
    });
    const generate = vi.fn(createReceipt);
    expect(await loadIdentity(() => false, generate)).toBeUndefined();
    expect(generate).not.toHaveBeenCalled();
    let allowed = true;
    const pending = loadIdentity(() => allowed);
    allowed = false;
    expect(await pending).toBeUndefined();
    expect(data.has(receiptKey)).toBe(false);
    expect(data.has(identityKey)).toBe(false);
  });
  it.each(["failed", "pending", "draft", "completed", "unknown"])(
    "does not report %s as verified completion",
    async (status) => {
      const scope = deletionScope(await deriveDistinctId(createReceipt()));
      const id = "00000000-0000-4000-8000-000000000001";
      const transport = vi
        .fn()
        .mockResolvedValueOnce({ count: 3 })
        .mockResolvedValueOnce({ id, status: "draft" })
        .mockResolvedValueOnce({ id, status });
      const op = new MockDeletionOperation(scope, transport);
      await expect(op.submit(scope.confirmation)).rejects.toThrow();
      expect(transport).not.toHaveBeenCalled();
      await op.preview();
      await expect(op.submit("DELETE *")).rejects.toThrow();
      expect((await op.submit(scope.confirmation)).completed).toBe(false);
      expect((await op.status()).completed).toBe(false);
      expect(JSON.stringify(transport.mock.calls)).not.toContain("secret");
      expect(scope.query).toMatch(
        /^SELECT uuid FROM events WHERE distinct_id = 'mtph1_[a-f0-9]{64}'$/,
      );
    },
  );
  it("rejects wildcard or injection scope", () => {
    expect(() => deletionScope("*' OR 1=1")).toThrow();
  });
});

// Real subprocess, fictional credential only: browser-format derivation must match Node.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
it("offline CLI reproduces browser ID, defaults dry-run and rejects live switches", async () => {
  const dir = fs.mkdtempSync(path.resolve(".tmp/receipt-test-"));
  try {
    const receipt = createReceipt();
    const file = path.join(dir, "receipt.json");
    fs.writeFileSync(file, JSON.stringify(receipt));
    const result = execFileSync(
      process.execPath,
      ["scripts/posthog-deletion.mjs", "--receipt", file],
      { encoding: "utf8" },
    );
    expect(JSON.parse(result).distinctId).toBe(await deriveDistinctId(receipt));
    expect(JSON.parse(result).mode).toBe("offline-dry-run");
    expect(result).not.toContain(receipt.secret);
    expect(() =>
      execFileSync(
        process.execPath,
        [
          "scripts/posthog-deletion.mjs",
          "--receipt",
          file,
          "--execute",
          "true",
        ],
        { stdio: "pipe" },
      ),
    ).toThrow();
  } finally {
    if (!dir.startsWith(path.resolve(".tmp") + path.sep))
      throw new Error("CLEANUP_SCOPE");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
