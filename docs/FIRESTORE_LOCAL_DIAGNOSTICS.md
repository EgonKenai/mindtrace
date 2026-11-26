# Isolated Firestore Diagnostics

Default: `pnpm diagnose:firestore` or `pnpm diagnose:firestore --offline`. This uses only an in-memory client. It does not import Firebase Admin or access a network, credentials, accounts, journals, plans or analyses. Log prefix: `[MindTrace Firestore Diagnostic]`. Output fields are stage, random testId, elapsedMs, fixed errorCategory and an allowlisted numeric statusCode.

## Future live execution: separate administrator authorization required

`pnpm diagnose:firestore --live --authorize-firestore-crud --confirm-project=YOUR_PROJECT_ID`

All three flags and an exact match with explicitly set `FIREBASE_PROJECT_ID` are required. Unknown arguments, CI, demo project identifiers and Emulator host settings reject live mode. No arbitrary collection, path or user ID is accepted. The tool does not load `.env.local`. Credentials must be securely provided by the administrator to the process, never copied into source or build images. It reuses the production Admin initializer and its default database selection. This is not a public API and does not use Firebase Authentication login.

One process creates one UUID document under `_mindtraceDiagnostics`. Its only fields are random testId, random ownership marker and fixed phase. Sequence: create, get/verify, update, get/verify, delete, get/verify absence. Normal logical database operations: two writes, one delete, three reads (including the absent document read). SDK transport/authentication retries may generate additional requests; this is not a guarantee of exact network-call or billing counts. No application-level automatic rerun or second document is created.

## State and deadlines

Each operation has a five-second local wait bound. Main work has forty seconds; cleanup has at most twenty seconds. The CLI has an independent sixty-second watchdog starting before module initialization. It emits cleanup_unconfirmed and exits non-zero if the process deadline is reached. It exits after the run even if SDK transports retain open handles.

A local wait timeout does not cancel the remote RPC. Pending mutations are tracked and awaited within the cleanup budget before deletion. Cleanup operates only on this run's document. If creation was not acknowledged, it checks both random ownership fields before deleting an existing document. A collision with other markers is never deleted. Mutation errors conservatively retain uncertainty even when a later read reports absence, because a lost acknowledgement does not prove remote cancellation.

`cleanup_confirmed` requires verified absence, no tracked pending writes and no uncertain failed mutation. Success additionally requires both read validations. Read/write errors, cleanup errors, pending writes and watchdog expiry exit non-zero; cleanup status remains explicit. Process termination cannot guarantee that an already transmitted write will not complete later. Retain the random testId for future administrator-only inspection/cleanup of that single fixed diagnostic path. Do not scan business collections or use bulk deletion. No TTL or recurring cleanup job is installed.

Permission and authentication codes (7/16) are separated from unavailable/deadline codes (14/4); these alone do not identify the exact network or IAM cause. SDK initialization is lazy, so the first create includes cold credential/token, DNS/TLS and transport initialization. Compare phase timings in fresh processes and warmed instances; a fresh process is not proof of a fresh CloudBase container. The tool does not restart instances.

## CloudBase feasibility

The current Docker runtime runs Node 24 and copies Next.js standalone output only. This CLI and its TypeScript runner are not application dependencies traced into standalone and are not in the ZIP packager's explicit script list. The running production image cannot be assumed to contain them or a working pnpm development environment. No image, Dockerfile, packager or deployment workflow is changed for this tool.

For future CloudBase-origin verification, use an administrator-authorized execution facility that actually exists for the service (console/exec capability must be verified), with a separately prepared diagnostic bundle and its runtime dependencies. Otherwise use a separately approved short-lived diagnostic job/container with matching region, network and credentials; differences in network policy must be documented. A desktop-only run cannot validate CloudBase egress. Either approach needs separate authorization to copy/run code or create cloud resources. Never add an unauthenticated diagnostic endpoint to work around missing exec access.

No live execution has been performed during implementation. Before live testing, confirm the target project/database, credentials, permission scope and recovery procedure. Admin bypasses Firestore client rules; fixed-path implementation checks are the isolation boundary. The diagnostic collection is operational test data, contains no UID or user content, is deleted per run, and is not user export/account-deletion data. Residues require explicit administrator cleanup; business collection coverage remains unchanged.
