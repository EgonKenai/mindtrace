import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";

// Explicit source allowlist: never copy the repository, environment or credentials.
const args = process.argv.slice(2);
if (args.length !== 0 && (args.length !== 2 || args[0] !== "--output")) {
  throw new Error("Expected --output under the project .tmp directory.");
}
const output = path.resolve(args[1] ?? ".tmp/firestore-readonly-function");
const relative = path.relative(path.resolve(".tmp"), output);
if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
  throw new Error("Build output must be inside the project .tmp directory.");
}
// Reuse the YAML parser already installed by the pnpm development toolchain.
const require = createRequire(
  path.resolve("node_modules/.pnpm/node_modules/build.cjs"),
);
const yaml = require("yaml");
const appLock = yaml.parse(readFileSync("pnpm-lock.yaml", "utf8"));
const admin = appLock.importers["."].dependencies["firebase-admin"];
if (admin.specifier !== "13.1.0" || admin.version !== "13.1.0") {
  throw new Error("Review the diagnostic dependency version before packaging.");
}
const keys = new Set();
function visit(key) {
  if (keys.has(key)) return;
  const snapshot = appLock.snapshots[key];
  if (!snapshot || !appLock.packages[key.split("(")[0]]) {
    throw new Error("Incomplete diagnostic dependency lock.");
  }
  keys.add(key);
  for (const [name, version] of Object.entries({
    ...snapshot.dependencies,
    ...snapshot.optionalDependencies,
  }))
    visit(`${name}@${version}`);
}
visit("firebase-admin@13.1.0");
const lock = {
  lockfileVersion: appLock.lockfileVersion,
  settings: appLock.settings,
  importers: { ".": { dependencies: { "firebase-admin": admin } } },
  packages: Object.fromEntries(
    [...keys]
      .sort()
      .map((key) => [key.split("(")[0], appLock.packages[key.split("(")[0]]]),
  ),
  snapshots: Object.fromEntries(
    [...keys].sort().map((key) => [key, appLock.snapshots[key]]),
  ),
};
mkdirSync(path.dirname(output), { recursive: true });
// Refuse an existing directory: stale files must never silently enter a ZIP.
mkdirSync(output);
for (const name of [
  "cloudbase-firestore-readonly",
  "firestore-readonly-runner",
  "firestore-diagnostic-runner",
]) {
  let source = readFileSync(`scripts/${name}.ts`, "utf8");
  if (name === "firestore-diagnostic-runner") {
    // Reuse the existing classifier verbatim, without shipping the unused CRUD tool.
    const ast = ts.createSourceFile(
      `${name}.ts`,
      source,
      ts.ScriptTarget.ES2022,
      true,
    );
    const statements = ast.statements.filter(
      (statement) =>
        (ts.isFunctionDeclaration(statement) &&
          statement.name?.text === "classifyFirestoreError") ||
        (ts.isVariableStatement(statement) &&
          statement.declarationList.declarations.some(
            (declaration) =>
              ts.isIdentifier(declaration.name) &&
              declaration.name.text === "allowedCodes",
          )),
    );
    if (statements.length !== 2)
      throw new Error("Review the diagnostic classifier before packaging.");
    source = ts
      .createPrinter()
      .printList(
        ts.ListFormat.MultiLine,
        ts.factory.createNodeArray(statements),
        ast,
      );
  }
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  });
  writeFileSync(path.join(output, `${name}.js`), compiled.outputText);
}
writeFileSync(path.join(output, "pnpm-lock.yaml"), yaml.stringify(lock));
writeFileSync(
  path.join(output, "index.js"),
  '"use strict";\nexports.main = require("./cloudbase-firestore-readonly.js").main;\n',
);
writeFileSync(
  path.join(output, "package.json"),
  JSON.stringify(
    {
      name: "mindtrace-firestore-readonly-function",
      version: "1.0.0",
      private: true,
      main: "index.js",
      engines: { node: ">=20" },
      dependencies: { "firebase-admin": "13.1.0" },
    },
    null,
    2,
  ) + "\n",
);
console.info(
  "Readonly function and isolated dependency lock compiled. No deployment performed.",
);
