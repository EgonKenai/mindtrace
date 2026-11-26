/* eslint-disable @typescript-eslint/no-require-imports -- Isolated Node build launcher. */
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
function fingerprint(root) {
  const h = require("node:crypto")
    .createHash("sha256")
    .update("closed-cn-staging-v4");
  function visit(file) {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error("SOURCE_LINK_REJECTED");
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file).sort())
        visit(path.join(file, name));
    } else {
      h.update(path.relative(root, file));
      h.update(fs.readFileSync(file));
    }
  }
  for (const p of [
    "src",
    "public",
    "package.json",
    "pnpm-lock.yaml",
    "tsconfig.json",
    "next.config.ts",
  ])
    visit(path.join(root, p));
  return h.digest("hex");
}
function safeEnvironment() {
  const env = {};
  for (const k of [
    "PATH",
    "Path",
    "SystemRoot",
    "WINDIR",
    "COMSPEC",
    "ComSpec",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "PATHEXT",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramW6432",
  ])
    if (process.env[k]) env[k] = process.env[k];
  return {
    ...env,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    CI: "1",
  };
}
function stageBuild(root) {
  if (path.resolve(root).toLowerCase() !== "d:\\projects\\ai-mood-journal")
    throw new Error("FIXED_WORKSPACE_REQUIRED");
  const parent = path.join(root, ".tmp");
  if (fs.existsSync(parent) && fs.lstatSync(parent).isSymbolicLink())
    throw new Error("STAGING_PARENT_LINKED");
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, "cn-browser-"));
  const digest = fingerprint(root),
    cache = path.join(parent, "cn-browser-cache.json");
  if (fs.existsSync(cache)) {
    if (fs.lstatSync(cache).isSymbolicLink())
      throw new Error("CACHE_LINK_REJECTED");
    const previous = JSON.parse(fs.readFileSync(cache, "utf8"));
    if (previous.digest === digest) {
      const target = path.resolve(previous.stage);
      if (
        !target.startsWith(parent + path.sep + "cn-browser-") ||
        fs.lstatSync(target).isSymbolicLink()
      )
        throw new Error("CACHE_SCOPE_REJECTED");
      if (fs.existsSync(path.join(target, ".next/BUILD_ID"))) return target;
    }
  }
  const appKeep = [
    "layout.tsx",
    "globals.css",
    "cn",
    "api/cn",
    "api/v1/entries/route.ts",
  ];
  for (const dir of ["src", "public"])
    fs.cpSync(path.join(root, dir), path.join(stage, dir), {
      recursive: true,
      filter: (p) => {
        if (fs.lstatSync(p).isSymbolicLink())
          throw new Error("SOURCE_LINK_REJECTED");
        const name = path.basename(p);
        const app = path.join(root, "src", "app");
        if (p.startsWith(app + path.sep)) {
          const rel = path.relative(app, p).split(path.sep).join("/");
          if (
            !appKeep.some(
              (k) =>
                rel === k || rel.startsWith(k + "/") || k.startsWith(rel + "/"),
            )
          )
            return false;
        }
        return (
          !name.startsWith(".env") &&
          !/\.pem$|\.key$|service.?account|firebase-adminsdk/i.test(name)
        );
      },
    });
  for (const file of [
    "package.json",
    "pnpm-lock.yaml",
    "tsconfig.json",
    "next.config.ts",
  ])
    fs.copyFileSync(path.join(root, file), path.join(stage, file));
  // Preserve raw 127.0.0.1 HTTPS origin instead of NextURL's localhost alias.
  // This does not relax the application's exact Origin/CSRF checks.
  const ts = require("typescript");
  const configFile = path.join(stage, "next.config.ts");
  let additions = 0;
  const transformed = ts.transform(
    ts.createSourceFile(
      configFile,
      fs.readFileSync(configFile, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    ),
    [
      (context) => {
        const visit = (node) => {
          if (
            ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.name.text === "nextConfig" &&
            node.initializer &&
            ts.isObjectLiteralExpression(node.initializer)
          ) {
            additions++;
            return ts.factory.updateVariableDeclaration(
              node,
              node.name,
              node.exclamationToken,
              node.type,
              ts.factory.updateObjectLiteralExpression(node.initializer, [
                ...node.initializer.properties,
                ts.factory.createPropertyAssignment(
                  "skipMiddlewareUrlNormalize",
                  ts.factory.createTrue(),
                ),
              ]),
            );
          }
          return ts.visitEachChild(node, visit, context);
        };
        return (source) => ts.visitNode(source, visit);
      },
    ],
  );
  try {
    if (additions !== 1) throw new Error("STAGING_CONFIG_SHAPE_REJECTED");
    fs.writeFileSync(
      configFile,
      ts.createPrinter().printFile(transformed.transformed[0]),
    );
  } finally {
    transformed.dispose();
  }
  fs.symlinkSync(
    path.join(root, "node_modules"),
    path.join(stage, "node_modules"),
    "junction",
  );
  const result = spawnSync(
    process.execPath,
    [path.join(root, "node_modules/next/dist/bin/next"), "build", "--webpack"],
    {
      cwd: stage,
      env: safeEnvironment(),
      stdio: "pipe",
      timeout: 300000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    },
  );
  if (result.status !== 0) {
    const text =
      String(result.stdout ?? "") + "\n" + String(result.stderr ?? "");
    const diagnostic = text
      .split(/\r?\n/)
      .filter(
        (s) =>
          /Error:|Type error:|Module not found|Failed to|error TS|ENOENT|EPERM/.test(
            s,
          ) && !/(prompt|api.?key|private.?key|password)/i.test(s),
      )
      .map((s) => s.replace(/\x1b\[[0-9;]*m/g, "").slice(0, 240))
      .slice(0, 8);
    fs.writeFileSync(
      path.join(stage, "build-status.json"),
      JSON.stringify({
        passed: false,
        exitCode: result.status,
        errorCode: result.error?.code ?? null,
        diagnostic,
      }),
    );
    throw new Error("ISOLATED_NEXT_BUILD_FAILED");
  }
  if (
    !fs.existsSync(path.join(stage, ".next/server/app/cn/auth/login/page.js"))
  )
    throw new Error("COMPILED_CN_PAGE_MISSING");
  if (fingerprint(root) !== digest)
    throw new Error("SOURCE_CHANGED_DURING_BUILD");
  fs.writeFileSync(
    path.join(stage, "build-status.json"),
    JSON.stringify({ passed: true }),
  );
  fs.writeFileSync(cache, JSON.stringify({ stage, digest }));
  return stage;
}
module.exports = { stageBuild, safeEnvironment };
if (require.main === module) {
  try {
    const stage = stageBuild(path.resolve(__dirname, ".."));
    process.stdout.write(JSON.stringify({ stage }) + "\n");
  } catch {
    process.stderr.write("CLOSED_BUILD_FAILED\n");
    process.exitCode = 1;
  }
}
