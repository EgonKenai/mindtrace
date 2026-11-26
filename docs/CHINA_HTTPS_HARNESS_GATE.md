# HTTPS browser harness: module-instance safety gate

## Current checkpoint: compiled HTTPS gate passed

The historical module-local failure below is now resolved by the explicitly
installed, PID-bound Node `process` registry described in
[China browser acceptance](CHINA_BROWSER_ACCEPTANCE.md). The source installer and
actual compiled Next page/API returned the same per-run diagnostic identity in a
real browser. Default Firebase configuration and removal of registration both
returned 404. This does not imply sharing across workers or processes.

Latest probe evidence:
`.tmp/china-browser-728cdc20-82be-4247-bb27-ca00a8b6c3fe.json`.
All nine probe stages passed, exit 0, listener closed, no database or real
CloudBase request. Full PostgreSQL-backed browser acceptance still requires the
six existing passwords entered through the new `-ChinaBrowser` launcher.

## Historical inspection result

The current China runtime is held in a module-local `let installed`. A process
loading the source installer and Next loading compiled App Router modules are not
proven to use the same JavaScript module instance. Sharing a PID alone is not proof.
The existing `.next/server/app` build inspected at this checkpoint also does not
contain `cn/auth`; using that build would not test the current pages at all.

The new offline regression compiles two isolated copies of the current runtime
module in the SAME Node process. Installing a shape-only sentinel in copy A leaves
copy B disabled. This reproduces the module-instance hazard; it is NOT a real Next
browser execution or proof that every Next bundler configuration necessarily fails.
No database, credentials, network, cookies or CloudBase calls are involved.

Accordingly this checkpoint does not start an HTTPS server, generate a certificate,
request passwords or claim browser acceptance. A fresh normal Next server or a
handwritten substitute page is not an acceptable injected test environment.

## Required next implementation and proof

1. Introduce a narrowly scoped test-only process registry or a Next-owned test
   bootstrap. It must retain all existing configuration/loopback gates and require
   explicit server-process installation, not an environment-only switch or HTTP
   installation endpoint. Cross-process/VM visibility must fail closed.
2. Verify actual compiled page AND API access to the exact installed runtime using
   a per-run, non-authentication diagnostic identity and PID check. Do not rely on
   a unit-module import or infer success from Next startup. No session credential
   or database secret may serve as the diagnostic identity.
3. Prepare a fresh isolated Next build from an allowlisted staging tree without
   environment files, service credentials or deployment artifacts. Do not reuse
   the stale `.next` or allow a test build to load production local credentials.
4. Bind Node HTTPS explicitly to 127.0.0.1 only; use a process-local self-signed
   certificate and private key. No certificate-store installation, public tunnel
   or HTTP/Secure-cookie workaround. Restrict Playwright certificate exceptions
   and every browser destination to the authorized loopback origin.
5. After the page/API runtime handshake succeeds, run the fixed PostgreSQL
   preflight and existing masked six-login flow, compose actual local repositories
   and mock CloudBase, and execute the expanded browser assertions with retries 0.
   Never substitute fake SQL/Maps for the requested real database acceptance.
6. Preserve failure evidence; clean only captured test-owned fixtures on success;
   close browser, HTTPS sockets and pools, then normally stop the instance and
   verify PID/port state. Fail closed on unproved runtime identity or unknown data.

These are pending implementation steps, not claims that a working launch command
or complete browser harness is already available. The existing backend PowerShell
launcher cannot be presented as a browser launcher. No historical migration,
production auth code, environment setting or existing evidence is changed here.
