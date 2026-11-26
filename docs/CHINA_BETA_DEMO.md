# China Limited Beta Demo

The public `/zh-CN/demo` uses `POST /api/v1/demo/reflection` without a Firebase session, Firebase Admin calls, or Firestore access. The standalone demo header skips session verification even when the visitor carries an old session cookie. Personal routes retain their existing authorization.

`AI_PROVIDER=qwen` selects the existing Qwen feedback adapter. An absent selector continues to select Gemini. The existing input minimization, deterministic safety routing, provider timeout, strict output schema, output safety checks and fixed fallback remain in place. No demo text or generated result is persisted by MindTrace. The third-party provider's retention terms still apply; the form explains this before submission.

## Abuse Controls

- Exact Origin validation against `APP_ORIGIN`.
- JSON body limited to 8,192 bytes, with a five-second read deadline; the existing 1,200-character strict schema still applies.
- Instance-wide budget of 20 accepted attempts per ten-minute window, including invalid attempts, and at most two concurrent requests. Cookie removal and forwarding-header spoofing cannot bypass this budget.
- Existing three-use cookie limit remains an additional convenience restriction.
- Successful reflection responses are marked `Cache-Control: no-store`.

The limiter is in memory, resets on restart and is independent per process/replica. It is not a durable per-person quota. For this small invitation-only test, set CloudBase minimum/maximum instances to one and add gateway/WAF request and body-size limits before sharing. Multiple Node workers also multiply the budget. Do not advertise this as unrestricted public access. IPs and journal text are not stored by the limiter. Platform request logging must not capture bodies, cookies or authorization headers.

## Guided Test

1. Open `/zh-CN/demo` in a private browser window from the target network.
2. Read the third-party processing notice. Choose the fictional example button or enter non-identifying, low-risk text.
3. Generate a reflection and verify Chinese content, safety disclaimer and temporary-input notice.
4. Verify busy/rate-limit messaging, fallback messaging and that leaving the page discards the result.
5. Account signup remains available as a link, but Firebase connectivity is still required for signup and private journal features. It is not part of the anonymous test prerequisite.

## CloudBase Redeployment

Back up the previous ZIP with a unique filename, then run `powershell -NoProfile -File scripts/package-cloudbase.ps1 -PublicConfigPath cloudbase/firebase-public.json`. Keep backups intact. Upload the newly scanned ZIP through CloudBase Run local-code deployment, root Dockerfile and port 3000. Keep server keys in runtime configuration only, set `APP_ORIGIN` to the exact HTTPS test origin, select `AI_PROVIDER=qwen`, and leave Firebase Emulator host variables unset. Configure the instance/gateway limits above. Do not redeploy Vercel.

Local mocks do not verify CloudBase ingress configuration, third-party retention settings or real provider/network availability. Verify those on the China deployment before inviting testers. Anonymous access does not make Firebase reachable for registered-user features.
