/* eslint-disable @typescript-eslint/no-require-imports -- Offline plan and read-only key graph, no live cleanup adapter. */
const { createHash } = require("node:crypto");
const groups = [
  "accounts",
  "identities",
  "productConsents",
  "aiConsents",
  "journals",
  "sessions",
  "credentials",
  "feedback",
];
const counts = [5, 5, 5, 5, 1, 7, 2, 0];
const keys = {
  accounts: ["appUserId"],
  identities: ["identityId"],
  productConsents: ["appUserId", "consentId"],
  aiConsents: ["appUserId", "consentId"],
  journals: ["appUserId", "entryId"],
  sessions: ["sessionId"],
  credentials: ["sessionId"],
  feedback: ["appUserId", "entryId", "revision"],
};
const fields = {
  ...keys,
  identities: ["identityId", "appUserId", "provider", "issuer", "matchesRun"],
  journals: ["appUserId", "entryId", "revision"],
  sessions: [
    "sessionId",
    "appUserId",
    "identityId",
    "provider",
    "issuer",
    "environmentId",
    "clientId",
  ],
};
function reject(code) {
  throw new Error(code);
}
function analyze(snapshot) {
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      snapshot?.run ?? "",
    )
  )
    reject("PLAN_RUN_REJECTED");
  const normalized = { run: snapshot.run };
  for (const [index, group] of groups.entries()) {
    const rows = snapshot[group];
    if (!Array.isArray(rows) || rows.length !== counts[index])
      reject("PLAN_COUNT_MISMATCH");
    const values = rows.map((row) => {
      if (
        !row ||
        typeof row !== "object" ||
        Object.keys(row).some((k) => !fields[group].includes(k))
      )
        reject("PLAN_UNEXPECTED_FIELD");
      for (const key of keys[group])
        if (
          !(
            typeof row[key] === "string" &&
            row[key].length > 0 &&
            row[key].length <= 128
          ) &&
          !(
            key === "revision" &&
            Number.isSafeInteger(row[key]) &&
            row[key] > 0
          )
        )
          reject("PLAN_KEY_REJECTED");
      return JSON.stringify(keys[group].map((k) => row[k]));
    });
    if (new Set(values).size !== values.length) reject("PLAN_DUPLICATE_KEY");
    normalized[group] = [...rows]
      .map((r) =>
        Object.fromEntries(
          Object.keys(r)
            .sort()
            .map((k) => [k, r[k]]),
        ),
      )
      .sort((a, b) => {
        const left = JSON.stringify(a),
          right = JSON.stringify(b);
        return left < right ? -1 : left > right ? 1 : 0;
      });
  }
  const owners = new Set(snapshot.accounts.map((r) => r.appUserId));
  const identities = new Map(snapshot.identities.map((r) => [r.identityId, r]));
  for (const row of snapshot.identities) {
    if (
      !owners.has(row.appUserId) ||
      row.provider !== "cloudbase" ||
      row.issuer !== "cloudbase:ap-shanghai:fictional-browser" ||
      row.matchesRun !== true
    )
      reject("PLAN_IDENTITY_PROVENANCE_REJECTED");
  }
  for (const owner of owners)
    if (snapshot.identities.filter((i) => i.appUserId === owner).length !== 1)
      reject("PLAN_IDENTITY_MAPPING_REJECTED");
  for (const group of ["productConsents", "aiConsents"])
    for (const owner of owners)
      if (snapshot[group].filter((r) => r.appUserId === owner).length !== 1)
        reject("PLAN_CONSENT_MAPPING_REJECTED");
  for (const group of [
    "productConsents",
    "aiConsents",
    "journals",
    "sessions",
    "feedback",
  ])
    for (const row of snapshot[group])
      if (!owners.has(row.appUserId)) reject("PLAN_FOREIGN_OWNER");
  for (const row of snapshot.sessions) {
    const i = identities.get(row.identityId);
    if (
      !i ||
      i.appUserId !== row.appUserId ||
      row.provider !== i.provider ||
      row.issuer !== i.issuer ||
      row.environmentId !== "fictional-browser" ||
      row.clientId !== "fictional-browser-client"
    )
      reject("PLAN_SESSION_FK_REJECTED");
  }
  const sessions = new Set(snapshot.sessions.map((r) => r.sessionId));
  for (const r of snapshot.credentials)
    if (!sessions.has(r.sessionId)) reject("PLAN_CREDENTIAL_FK_REJECTED");
  const journals = new Set(
    snapshot.journals.map((r) => JSON.stringify([r.appUserId, r.entryId])),
  );
  for (const r of snapshot.feedback)
    if (!journals.has(JSON.stringify([r.appUserId, r.entryId])))
      reject("PLAN_FEEDBACK_FK_REJECTED");
  const baselineNames = [
    "mindtrace.accounts",
    "mindtrace.auth_identities",
    "mindtrace.product_consents",
    "mindtrace.ai_processing_consents",
    "mindtrace.journal_entries",
    "mindtrace_auth.sessions",
    "mindtrace_auth.session_credentials",
    "mindtrace_feedback.entries",
    "mindtrace_auth.verification_challenges",
    "mindtrace_auth.rate_limit_buckets",
  ];
  if (
    !Array.isArray(snapshot.untouched) ||
    snapshot.untouched.length !== 10 ||
    new Set(snapshot.untouched.map((r) => r.table)).size !== 10 ||
    snapshot.untouched.some(
      (r) =>
        !baselineNames.includes(r.table) ||
        !Number.isSafeInteger(r.count) ||
        r.count < 0,
    )
  )
    reject("PLAN_BASELINE_REJECTED");
  for (const [i, table] of baselineNames.slice(0, 8).entries())
    if (snapshot.untouched.find((r) => r.table === table).count < counts[i])
      reject("PLAN_BASELINE_REJECTED");
  normalized.untouched = [...snapshot.untouched].sort((a, b) =>
    a.table < b.table ? -1 : a.table > b.table ? 1 : 0,
  );
  return {
    digest: createHash("sha256")
      .update(JSON.stringify(normalized))
      .digest("hex"),
    counts: Object.fromEntries(groups.map((g, i) => [g, counts[i]])),
    keyGraphValid: true,
    provenance: "candidate_graph_only",
    cleanupAuthorized: false,
  };
}
async function capture(client, run, untouched) {
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      run ?? "",
    )
  )
    reject("PLAN_RUN_REJECTED");
  const prefix = `fictional-browser-${run}-`;
  const owners =
    "SELECT app_user_id FROM mindtrace.auth_identities WHERE provider='cloudbase' AND issuer='cloudbase:ap-shanghai:fictional-browser' AND left(subject,length($1))=$1";
  const snapshot = { run, untouched };
  const queries = {
    accounts: `SELECT app_user_id AS "appUserId" FROM mindtrace.accounts WHERE app_user_id IN (${owners})`,
    identities: `SELECT identity_id::text AS "identityId",app_user_id AS "appUserId",provider,issuer,left(subject,length($1))=$1 AS "matchesRun" FROM mindtrace.auth_identities WHERE app_user_id IN (${owners})`,
    productConsents: `SELECT app_user_id AS "appUserId",consent_id AS "consentId" FROM mindtrace.product_consents WHERE app_user_id IN (${owners})`,
    aiConsents: `SELECT app_user_id AS "appUserId",consent_id AS "consentId" FROM mindtrace.ai_processing_consents WHERE app_user_id IN (${owners})`,
    journals: `SELECT app_user_id AS "appUserId",entry_id AS "entryId",revision::text AS revision FROM mindtrace.journal_entries WHERE app_user_id IN (${owners})`,
    sessions: `SELECT session_id::text AS "sessionId",app_user_id AS "appUserId",identity_id::text AS "identityId",provider,issuer,environment_id AS "environmentId",client_id AS "clientId" FROM mindtrace_auth.sessions WHERE app_user_id IN (${owners})`,
    credentials: `SELECT c.session_id::text AS "sessionId" FROM mindtrace_auth.session_credentials c JOIN mindtrace_auth.sessions s ON s.session_id=c.session_id WHERE s.app_user_id IN (${owners})`,
    feedback: `SELECT app_user_id AS "appUserId",entry_id AS "entryId",revision::text AS revision FROM mindtrace_feedback.entries WHERE app_user_id IN (${owners})`,
  };
  for (const group of groups)
    snapshot[group] = (await client.query(queries[group], [prefix])).rows;
  return snapshot;
}
// No SQL adapter or CLI invokes this executor. Tests inject fictional transaction methods.
// A future live adapter needs a separate review, exact row locks and independently proven provenance.
async function executeApprovedPlan(adapter, approval) {
  if (
    approval?.authorization !== "EXACT_FICTIONAL_OWNER_CLEANUP" ||
    approval?.provenance !== "independently_confirmed" ||
    !/^[a-f0-9]{64}$/.test(approval?.digest ?? "")
  )
    reject("PLAN_EXPLICIT_APPROVAL_REQUIRED");
  let dispatched = false,
    begun = false;
  try {
    await adapter.beginFixedLocalTransaction();
    begun = true;
    await adapter.verifyTargetHashesAndLock();
    const snapshot = await adapter.readLockedKeyGraph();
    const plan = analyze(snapshot);
    if (plan.digest !== approval.digest) reject("PLAN_WHITELIST_MISMATCH");
    const removed = await adapter.deleteExactAccounts(
      snapshot.accounts.map((r) => r.appUserId),
    );
    if (removed !== 5) reject("PLAN_DELETE_COUNT_MISMATCH");
    const after = await adapter.verifyTargetsAbsentAndUntouchedCounts(snapshot);
    if (after !== true) reject("PLAN_POSTCHECK_FAILED");
    dispatched = true;
    await adapter.commit();
    return { state: "committed", deletedAccounts: 5 };
  } catch {
    if (dispatched) return { state: "commit_unknown", retryAllowed: false };
    let rollbackConfirmed = !begun;
    if (begun) {
      try {
        await adapter.rollback();
        rollbackConfirmed = true;
      } catch {
        rollbackConfirmed = false;
      }
    }
    return {
      state: rollbackConfirmed ? "rolled_back" : "rollback_unconfirmed",
      retryAllowed: false,
    };
  }
}
module.exports = { analyze, capture, executeApprovedPlan };
