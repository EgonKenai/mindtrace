"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- Verify the deployed CommonJS dependency tree without an ESM loader. */

const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync } = require("node:crypto");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");

const rootFiles = new Set([
  "index.js",
  "cloudbase-firestore-readonly.js",
  "firestore-readonly-runner.js",
  "firestore-diagnostic-runner.js",
  "package.json",
  "pnpm-lock.yaml",
]);
const privateKeyPattern =
  /-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH PRIVATE KEY)-----[ \t]*(?:\\[nr]|\r?\n)(?:[A-Za-z0-9+/=]|\\[nr]|\s){64,}/;
let currentCheck = "file_inspection";
function included(relative) {
  const parts = relative.split("/");
  return (
    rootFiles.has(relative) ||
    (parts[0] === "node_modules" &&
      !parts.some((part) =>
        [
          ".bin",
          ".pnpm",
          ".cache",
          ".modules.yaml",
          ".pnpm-workspace-state-v1.json",
        ].includes(part),
      ))
  );
}
function inspectPackage(directory) {
  const files = [];
  function walk(current) {
    for (const item of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, item.name);
      const relative = path.relative(directory, full).split(path.sep).join("/");
      if (
        !included(relative) &&
        !rootFiles.has(relative) &&
        relative !== "node_modules"
      ) {
        if (!relative.startsWith("node_modules/"))
          throw new Error("Unexpected package root entry");
        continue;
      }
      if (fs.lstatSync(full).isSymbolicLink())
        throw new Error("Package contains a symbolic link");
      if (item.isDirectory()) {
        walk(full);
        continue;
      }
      if (!included(relative)) continue;
      if (
        /(^|\/)(\.env(?:\..*)?|\.git|credentials|.*service[-_]?account.*\.json)(\/|$)/i.test(
          relative,
        ) ||
        /\.(pem|key|p12|pfx|node|exe|dll|zip|log)$/i.test(relative)
      )
        throw new Error("Forbidden package file");
      const bytes = fs.readFileSync(full);
      const text = bytes.toString("utf8");
      if (
        privateKeyPattern.test(text) ||
        (relative.endsWith(".json") &&
          /"type"\s*:\s*"service_account"/.test(text)) ||
        /(?:AIza[\w-]{35}|AKIA[A-Z0-9]{16}|sk-[A-Za-z0-9_-]{24,})/.test(text)
      ) {
        throw Object.assign(
          new Error("Potential credential content in package file"),
          {
            safeFile: relative,
            safePattern: privateKeyPattern.test(text)
              ? "private_key_body"
              : "credential_pattern",
          },
        );
      }
      files.push({
        path: relative,
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
    }
  }
  walk(directory);
  for (const name of rootFiles)
    assert(
      files.some((file) => file.path === name),
      "Required root file missing",
    );
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

async function verifyRuntime(directory) {
  currentCheck = "dependency_graph";
  // Also enforced via NODE_OPTIONS in the isolated child; never permit SDK traffic.
  require("./offline-network-guard.cjs");
  // Sanitize this verifier subprocess, never read or use inherited real credentials.
  for (const name of [
    "FIREBASE_CLIENT_EMAIL",
    "FIREBASE_PRIVATE_KEY",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "FIRESTORE_EMULATOR_HOST",
    "FIREBASE_AUTH_EMULATOR_HOST",
    "FIRESTORE_HOST",
    "GOOGLE_CLOUD_FIRESTORE_EMULATOR_ADDRESS",
    "MINDTRACE_DIAGNOSTIC_REGION",
  ])
    delete process.env[name];
  process.env.MINDTRACE_FIRESTORE_DIAGNOSTIC_ENABLED = "false";
  const localRequire = createRequire(path.join(directory, "package.json"));
  const loadPackage = (name, from = localRequire) => {
    const file = from.resolve
      .paths("__diagnostic_package_search__")
      .map((base) => path.join(base, name, "package.json"))
      .find((candidate) => fs.existsSync(candidate));
    assert(file, "Required dependency missing");
    const info = JSON.parse(fs.readFileSync(file, "utf8"));
    assert(
      path.relative(directory, fs.realpathSync(file)).split(path.sep)[0] !==
        "..",
      "Dependency escaped deployment package",
    );
    return { info, require: createRequire(file), file };
  };
  const packages = [];
  const visited = new Set();
  const semver = require(
    path.resolve("node_modules/.pnpm/node_modules/semver"),
  );
  const yaml = require(path.resolve("node_modules/.pnpm/node_modules/yaml"));
  const lock = yaml.parse(
    fs.readFileSync(path.join(directory, "pnpm-lock.yaml"), "utf8"),
  );
  function check(name, from) {
    const pkg = loadPackage(name, from);
    if (visited.has(pkg.file)) return;
    visited.add(pkg.file);
    assert(
      lock.packages[`${pkg.info.name}@${pkg.info.version}`],
      "Dependency is not in the isolated lockfile",
    );
    if (pkg.info.engines?.node)
      assert(
        semver.satisfies("20.19.0", pkg.info.engines.node),
        "Dependency does not support target Node.js 20.19",
      );
    packages.push({ name: pkg.info.name, version: pkg.info.version });
    for (const dependency of Object.keys(pkg.info.dependencies ?? {}))
      check(dependency, pkg.require);
    for (const dependency of Object.keys(pkg.info.optionalDependencies ?? {})) {
      if (
        !pkg.require.resolve
          .paths("__diagnostic_package_search__")
          .some((base) =>
            fs.existsSync(path.join(base, dependency, "package.json")),
          )
      )
        continue;
      check(dependency, pkg.require);
    }
  }
  check("firebase-admin", localRequire);
  currentCheck = "sdk_imports";
  const admin = localRequire("firebase-admin/app");
  const firestore = localRequire("firebase-admin/firestore");
  const cloudFirestore = loadPackage(
    "@google-cloud/firestore",
    loadPackage("firebase-admin").require,
  );
  const grpc = cloudFirestore.require("@grpc/grpc-js");
  assert.equal(typeof grpc.credentials.createSsl, "function");
  currentCheck = "protobuf";
  const protobuf = cloudFirestore.require("protobufjs");
  const protos = cloudFirestore.require("./build/protos/v1.json");
  const message = protobuf.Root.fromJSON(protos).lookupType(
    "google.firestore.v1.BatchGetDocumentsRequest",
  );
  assert(
    message.decode(
      message
        .encode(
          message.create({ database: "projects/offline/databases/(default)" }),
        )
        .finish(),
    ),
  );
  currentCheck = "handler";
  assert.deepEqual(
    Object.keys(localRequire("./firestore-diagnostic-runner.js")),
    ["classifyFirestoreError"],
  );
  const fn = localRequire("./index.js");
  const offline = await fn.main({ mode: "offline" });
  assert.equal(offline.mode, "offline");
  assert.equal(offline.success, true);
  const rejected = await fn.main({
    mode: "live-readonly",
    authorizeRead: true,
    confirmProject: "mindtrace-prod",
  });
  assert.equal(
    rejected.success,
    false,
    "Live invocation must fail with the runtime switch absent",
  );
  // Synthetic key exists only in process memory; never request a token or call get().
  currentCheck = "synthetic_admin";
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const app = admin.initializeApp(
    {
      projectId: "offline-diagnostic-only",
      credential: admin.cert({
        projectId: "offline-diagnostic-only",
        clientEmail: "synthetic@example.invalid",
        privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
      }),
    },
    "offline-package-verification",
  );
  const db = firestore.getFirestore(app);
  assert.equal(
    db.doc("_mindtraceDiagnostics/offline").path,
    "_mindtraceDiagnostics/offline",
  );
  await db.terminate();
  await admin.deleteApp(app);
  return {
    node: process.versions.node,
    targetEngineChecksPassed: true,
    dependencyCount: packages.length,
    versions: packages.filter((pkg) =>
      [
        "firebase-admin",
        "@google-cloud/firestore",
        "@grpc/grpc-js",
        "google-gax",
      ].includes(pkg.name),
    ),
    offlinePassed: true,
    unauthorizedLiveRejected: true,
    syntheticAdminInitialized: true,
    protobufPassed: true,
  };
}

module.exports = { inspectPackage, verifyRuntime };
if (require.main === module) {
  const directory = path.resolve(process.argv[2] ?? "");
  const manifest = process.argv[3];
  (async () => {
    const files = inspectPackage(directory);
    const runtime = await verifyRuntime(directory);
    if (manifest)
      fs.writeFileSync(manifest, JSON.stringify({ files, runtime }, null, 2));
    console.info(
      JSON.stringify({ packageFileCount: files.length, ...runtime }),
    );
  })().catch((error) => {
    console.error(
      JSON.stringify({
        category: "package_validation_failed",
        stage: currentCheck,
        file: error.safeFile ?? null,
        pattern: error.safePattern ?? null,
        code: [
          "MODULE_NOT_FOUND",
          "ERR_PACKAGE_PATH_NOT_EXPORTED",
          "ERR_ASSERTION",
          "OFFLINE_NETWORK_BLOCKED",
        ].includes(error.code)
          ? error.code
          : null,
        check: [
          "Dependency escaped deployment package",
          "Dependency does not support target Node.js 20.19",
          "Required root file missing",
        ].includes(error.message)
          ? error.message
          : null,
      }),
    );
    process.exitCode = 1;
  });
}
