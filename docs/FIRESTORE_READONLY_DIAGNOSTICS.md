# Fixed-document Firestore read-only diagnostics

`pnpm diagnose:firestore:readonly` defaults to offline. Offline output represents simulated OAuth success and two absent documents, not actual cloud state. No Firebase SDK is imported in offline mode. No credentials or environment file is loaded automatically.

`HISTORICAL_DIAGNOSTIC_IDS` in `scripts/firestore-readonly-runner.ts` is a frozen allowlist containing the two user-confirmed historical diagnostic UUIDs. Offline test IDs remain separate. No document/collection/UID command-line argument is accepted. Adding these IDs does not authorize execution; live requests still require separate user approval.

Only after separate authorization, the future command is:

`pnpm diagnose:firestore:readonly --live-readonly --authorize-firestore-read --confirm-project=mindtrace-prod`

This command has not been executed. It requires explicit `FIREBASE_PROJECT_ID=mindtrace-prod`, existing Admin credentials, no Emulator/custom host settings and no CI. The existing Admin initializer selects `(default)` and the existing gRPC transport. The probe first calls the Admin credential's `getAccessToken()` without logging the token, then reads only the two fixed `_mindtraceDiagnostics/{id}` documents. It checks `.exists` and never calls `.data()`, queries a collection, writes, updates or deletes. Live execution may incur two document reads plus any SDK read retries; absent documents are not necessarily free.

The installed grpc-js implementation selects `grpc_proxy`, then `https_proxy`, then `http_proxy`, with bypass settings `no_grpc_proxy`/`no_proxy`. The proxy must support HTTP CONNECT and the tunneled TLS/HTTP2 connection. Node's `NODE_USE_ENV_PROXY=1` affects supported Node HTTP(S) clients; it does not establish that gRPC or the installed Google OAuth client works through the same proxy. Windows environment-name lookup differs from Linux. Set the intended proxy configuration in the launching terminal and verify that no bypass configuration excludes the Google endpoints; the tool does not change it or print it. Use a valid TLS trust chain; do not disable certificate validation.

The ordered output has only elapsedMs, errorCategory, statusCode, documentExists. Categories identify OAuth versus gRPC-read success/failure. `documentExists=null` means untested or failed, never confirmed absence. A failed OAuth step prevents Firestore reads. Each step has a ten-second local deadline; a separate thirty-five-second watchdog bounds the process, which exits with 0 only when OAuth and both reads complete. Reads may still be pending when the process exits, but no mutations were submitted. Errors contain allowlisted numeric codes only, never raw messages, URLs, credential fields or database bodies.

Do not run the existing CRUD tool for this investigation. Do not change CloudBase, production repositories or Firestore Rules. The default and live-readonly commands are separate from `diagnose:firestore`. No production entry point, API, Dockerfile or deployment packager is changed. These source scripts are not in the current deployment ZIP's explicit script list and are not traced application entry points.
