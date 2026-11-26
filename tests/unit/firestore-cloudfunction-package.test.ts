import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const { inspectPackage } = createRequire(import.meta.url)(
  "../../scripts/verify-firestore-cloudfunction.cjs",
) as {
  inspectPackage(
    directory: string,
  ): { path: string; size: number; sha256: string }[];
};
const directories: string[] = [];
function fixture() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "mindtrace-package-"));
  directories.push(directory);
  for (const name of [
    "index.js",
    "cloudbase-firestore-readonly.js",
    "firestore-readonly-runner.js",
    "firestore-diagnostic-runner.js",
    "package.json",
    "pnpm-lock.yaml",
  ]) {
    writeFileSync(path.join(directory, name), "{}");
  }
  mkdirSync(path.join(directory, "node_modules", "synthetic"), {
    recursive: true,
  });
  return directory;
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
describe("offline function deployment package protections", () => {
  it("compiles only the shared classifier, not the unused CRUD diagnostic", () => {
    mkdirSync(path.resolve(".tmp"), { recursive: true });
    const parent = mkdtempSync(path.resolve(".tmp/package-build-test-"));
    directories.push(parent);
    const output = path.join(parent, "function");
    execFileSync(
      process.execPath,
      ["scripts/build-firestore-cloudfunction.mjs", "--output", output],
      { env: { NODE_ENV: "test" } },
    );
    const classifier = readFileSync(
      path.join(output, "firestore-diagnostic-runner.js"),
      "utf8",
    );
    expect(classifier).toContain("classifyFirestoreError");
    expect(classifier).not.toContain("runFirestoreDiagnostic");
    expect(classifier).not.toContain("randomUUID");
    expect(
      readFileSync(path.join(output, "pnpm-lock.yaml"), "utf8"),
    ).not.toContain("next@");
  });
  it("only includes allowed roots and fingerprints every included byte", () => {
    const directory = fixture();
    const files = inspectPackage(directory);
    expect(files).toHaveLength(6);
    expect(files.every((file) => /^[a-f0-9]{64}$/.test(file.sha256))).toBe(
      true,
    );
  });
  it.each([".env.local", "service-account.json", ".git", "unrelated.ts"])(
    "rejects unexpected root %s",
    (name) => {
      const directory = fixture();
      writeFileSync(path.join(directory, name), "synthetic-only");
      expect(() => inspectPackage(directory)).toThrow();
    },
  );
  it("rejects service account JSON without printing the document", () => {
    const directory = fixture();
    writeFileSync(
      path.join(directory, "node_modules", "synthetic", "config.json"),
      JSON.stringify({
        type: "service_account",
        private_key: "not-a-real-key",
      }),
    );
    expect(() => inspectPackage(directory)).toThrow("Potential credential");
  });
  it("rejects a key-shaped synthetic fixture, not an SDK documentation placeholder", () => {
    const directory = fixture();
    const file = path.join(directory, "node_modules", "synthetic", "index.js");
    writeFileSync(file, "// -----BEGIN PRIVATE KEY-----\n...placeholder...\n");
    expect(() => inspectPackage(directory)).not.toThrow();
    writeFileSync(file, "-----BEGIN PRIVATE KEY-----\n" + "A".repeat(96));
    expect(() => inspectPackage(directory)).toThrow("Potential credential");
  });
  it("rejects platform-specific native binaries", () => {
    const directory = fixture();
    writeFileSync(
      path.join(directory, "node_modules", "synthetic", "binding.node"),
      "synthetic",
    );
    expect(() => inspectPackage(directory)).toThrow("Forbidden package file");
  });
  it("excludes installer links and cache artifacts from the ZIP manifest", () => {
    const directory = fixture();
    mkdirSync(path.join(directory, "node_modules", ".pnpm"));
    writeFileSync(
      path.join(directory, "node_modules", ".pnpm", "unused.txt"),
      "cache",
    );
    expect(
      inspectPackage(directory).some((file) => file.path.includes(".pnpm")),
    ).toBe(false);
  });
  it.each([
    "require('node:https').get('https://example.invalid')",
    "require('node:net').connect(443, 'example.invalid')",
    "require('node:tls').connect(443, 'example.invalid')",
    "require('node:dns').lookup('example.invalid')",
    "require('node:http2').connect('https://example.invalid')",
    "fetch('https://example.invalid')",
  ])("blocks network synchronously in packaging children: %s", (operation) => {
    const output = execFileSync(
      process.execPath,
      [
        "--require",
        path.resolve("scripts/offline-network-guard.cjs"),
        "-e",
        `try { ${operation}; process.exitCode = 1; } catch (error) { if (error.code !== 'OFFLINE_NETWORK_BLOCKED') process.exitCode = 1; else console.log('blocked'); }`,
      ],
      { encoding: "utf8", env: { NODE_ENV: "test" } },
    );
    expect(output.trim()).toBe("blocked");
  });
});
