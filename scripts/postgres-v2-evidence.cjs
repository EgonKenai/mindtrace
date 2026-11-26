/* eslint-disable @typescript-eslint/no-require-imports -- Local tool only. */
const fs = require("node:fs"),
  path = require("node:path");
function journal(root, directory, mode) {
  const parent = path.join(root, ".tmp");
  const dir = path.resolve(directory ?? "");
  if (
    !dir.startsWith(parent + path.sep) ||
    !/^postgres-v2-(?:recovery-)?[a-f0-9]{32}$/.test(path.basename(dir)) ||
    !["bootstrap", "upgrade", "test", "inspect"].includes(mode) ||
    fs.lstatSync(parent).isSymbolicLink() ||
    fs.lstatSync(dir).isSymbolicLink()
  )
    throw new Error("V2_EVIDENCE_SCOPE_REJECTED");
  let sequence = 0;
  return (record) => {
    const safe = {
      mode,
      sequence: ++sequence,
      stage: /^[a-z][a-z0-9_]{1,63}$/.test(record.stage ?? "")
        ? record.stage
        : "unknown",
    };
    Object.assign(
      safe,
      require("./postgres-v2-diagnostics.cjs").sanitize(record),
    );
    for (const key of ["passed", "registered", "retryAllowed"])
      if (typeof record[key] === "boolean") safe[key] = record[key];
    if (
      [
        "V2_DATABASE_OUTCOME_UNKNOWN",
        "V2_BOOTSTRAP_FAILED",
        "V2_ENTRY_FAILED",
      ].includes(record.failure)
    )
      safe.failure = record.failure;
    const file = path.join(
      dir,
      `${mode}-${String(sequence).padStart(4, "0")}.json`,
    );
    if (fs.existsSync(file)) throw new Error("V2_EVIDENCE_EXISTS");
    const pending = file + ".pending";
    fs.writeFileSync(pending, JSON.stringify(safe), { flag: "wx" });
    fs.renameSync(pending, file);
  };
}
module.exports = { journal };
