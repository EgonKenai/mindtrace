/* eslint-disable @typescript-eslint/no-require-imports -- Private source loader, not a global require hook. */
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const ts = require("typescript");
module.exports = function sourceLoader(stage) {
  const cache = new Map();
  function load(file) {
    file = path.resolve(file);
    if (
      !file.startsWith(path.join(stage, "src") + path.sep) ||
      !file.endsWith(".ts")
    )
      throw new Error("SOURCE_SCOPE_REJECTED");
    if (cache.has(file)) return cache.get(file).exports;
    const entry = { exports: {} };
    cache.set(file, entry);
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText;
    const native = createRequire(file);
    const req = (id) => {
      if (id === "server-only") return {};
      if (id.startsWith("@/") || id.startsWith(".")) {
        const candidate = id.startsWith("@/")
          ? path.join(stage, "src", id.slice(2))
          : path.resolve(path.dirname(file), id);
        return load(
          fs.existsSync(candidate + ".ts")
            ? candidate + ".ts"
            : path.join(candidate, "index.ts"),
        );
      }
      return native(id);
    };
    new Function("require", "module", "exports", code)(
      req,
      entry,
      entry.exports,
    );
    return entry.exports;
  }
  return load;
};
