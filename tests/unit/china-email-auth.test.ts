import { randomBytes } from "node:crypto";
import { expect, it, vi } from "vitest";
import { chinaFixture, origin, chinaConfig } from "../fixtures/china-auth";
import {
  ChinaRequestSecurity,
  cookie,
  opaque,
  preloginCookie,
  sessionCookie,
} from "@/server/auth/china/security";
import { createIsolatedChinaAuth } from "@/server/auth/china/factory";
import { ChallengeCipher } from "@/server/auth/china/challenge-cipher";
import { AuthProviderError } from "@/server/auth/providers/contracts";
import {
  CONSENT_VERSIONS,
  CURRENT_PRODUCT_CONSENT_ID,
} from "@/server/consent/constants";

it.each(["signin", "signup"] as const)(
  "explicit %s performs verified issuance, consumes challenge and creates a fresh HttpOnly session",
  async (intent) => {
    const f = chinaFixture(),
      s = await f.send(intent);
    expect(s.result.status).toBe(200);
    const result = await f.finish(s);
    expect(result.status).toBe(200);
    const body = await result.json();
    expect(body.authenticated).toBe(true);
    expect(body).not.toHaveProperty("accessToken");
    expect(body).not.toHaveProperty("appUserId");
    const value = f.sessionHeader(result);
    expect(value).toContain(sessionCookie);
    expect(value).not.toContain(s.cookie.slice(s.cookie.indexOf("=") + 1));
    expect(result.headers.getSetCookie().join(";")).toContain(
      "HttpOnly; Secure; SameSite=Strict",
    );
    const paths = f.transport.mock.calls.map(([r]) => new URL(r.url).pathname);
    expect(paths).toContain(
      intent === "signup" ? "/auth/v1/signup" : "/auth/v1/signin",
    );
    expect(paths).not.toContain(
      intent === "signup" ? "/auth/v1/signin" : "/auth/v1/signup",
    );
    expect([...f.challenges.values()][0].state).toBe("consumed");
    const issuance = f.transport.mock.calls.find(([r]) =>
      r.url.includes(intent === "signup" ? "/signup" : "/signin"),
    )![0];
    expect(JSON.parse(issuance.body!)).toEqual(
      intent === "signup"
        ? {
            email: "fictional@example.invalid",
            verification_token: "fictional-verification-token",
          }
        : { verification_token: "fictional-verification-token" },
    );
    const status = await f.handlers.session(f.req("session", undefined, value));
    expect(await status.json()).toMatchObject({
      authenticated: true,
      hasProductAccess: false,
      hasAiAccess: false,
    });
    expect(f.provisionChina.mock.calls[0][0]).toMatchObject({
      provider: "cloudbase",
      issuer: chinaConfig.issuer,
    });
  },
);
it("OTP replay and two concurrent consumers produce at most one upstream verify and one session", async () => {
  const f = chinaFixture(),
    s = await f.send();
  const responses = await Promise.all([f.finish(s), f.finish(s)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 400]);
  expect(
    f.transport.mock.calls.filter(([r]) =>
      r.url.includes("/verification/verify"),
    ),
  ).toHaveLength(1);
  expect((await f.finish(s)).status).toBe(400);
  expect(f.sessions.size).toBe(1);
});
it("prelogin binding rejects challenge theft before contacting the provider", async () => {
  const f = chinaFixture(),
    s = await f.send(),
    other = await f.begin(),
    calls = f.transport.mock.calls.length;
  const result = await f.handlers.verify(
    f.req(
      "verify",
      { challenge: s.challenge, code: "123456" },
      other.cookie,
      other.csrf,
    ),
  );
  expect(result.status).toBe(400);
  expect(f.transport).toHaveBeenCalledTimes(calls);
});
it.each(["missing", "bad", "cross-origin", "same-site"])(
  "rejects %s login CSRF before email or database access",
  async (kind) => {
    const f = chinaFixture(),
      b = await f.begin();
    const args = {
      email: "fictional@example.invalid",
      intent: "signin",
      defaults: { locale: "en", timeZone: "Asia/Shanghai" },
    };
    const extra: Record<string, string> =
      kind === "cross-origin"
        ? { origin: "https://attacker.invalid" }
        : kind === "same-site"
          ? { "sec-fetch-site": "same-site" }
          : {};
    const result = await f.handlers.send(
      f.req(
        "send",
        args,
        b.cookie,
        kind === "missing" ? undefined : kind === "bad" ? "bad" : b.csrf,
        extra,
      ),
    );
    expect(result.status).toBe(400);
    expect(f.sql.call).not.toHaveBeenCalled();
    expect(f.transport).not.toHaveBeenCalled();
  },
);
it("does not trust X-Forwarded-For; requires a server-injected network source", async () => {
  const f = chinaFixture(),
    b = await f.begin();
  const r = await f.handlers.send(
    f.req(
      "send",
      {
        email: "fictional@example.invalid",
        intent: "signin",
        defaults: { locale: "en", timeZone: "Asia/Shanghai" },
      },
      b.cookie,
      b.csrf,
      { "x-forwarded-for": "attacker-controlled" },
    ),
  );
  expect(r.status).toBe(200);
  expect(f.network).toHaveBeenCalledOnce();
  expect(JSON.stringify(f.sql.call.mock.calls)).not.toContain(
    "attacker-controlled",
  );
});
it("quota denial or database failure closes before challenge allocation or email send", async () => {
  for (const failure of ["denial", "database"]) {
    const f = chinaFixture();
    if (failure === "denial") f.setDenyLimit(true);
    else f.setSqlFailure("consume_limit");
    const s = await f.send();
    expect(s.result.status).toBe(failure === "denial" ? 429 : 400);
    expect(f.challenges.size).toBe(0);
    expect(f.transport).not.toHaveBeenCalled();
  }
});
it("wrong OTP attempts persist and the sixth attempt cannot contact upstream", async () => {
  const f = chinaFixture(),
    s = await f.send();
  f.transport.mockImplementation(
    async () =>
      new Response(JSON.stringify({ error: "invalid_verification_code" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
  );
  for (let i = 0; i < 6; i++) expect((await f.finish(s)).status).toBe(400);
  expect([...f.challenges.values()][0].failed_attempts).toBe(5);
  expect(f.transport.mock.calls).toHaveLength(6);
  expect(f.sessions.size).toBe(0);
});
it("provider timeout makes a challenge uncertain, never auto-retries or falls back to signup", async () => {
  const f = chinaFixture(),
    s = await f.send();
  f.transport.mockRejectedValue(new AuthProviderError("AUTH_TIMEOUT"));
  expect((await f.finish(s)).status).toBe(400);
  expect([...f.challenges.values()][0].state).toBe("uncertain");
  const calls = f.transport.mock.calls.length;
  expect((await f.finish(s)).status).toBe(400);
  expect(f.transport).toHaveBeenCalledTimes(calls);
  expect(f.provisionChina).not.toHaveBeenCalled();
});
it("unknown signin failure never guesses registration and public errors do not enumerate accounts", async () => {
  const messages = [];
  for (const error of ["user_not_found", "account_exists", "invalid_status"]) {
    const f = chinaFixture(),
      s = await f.send();
    const original = f.transport.getMockImplementation()!;
    f.transport.mockImplementation(async (r) =>
      r.url.includes("/signin")
        ? new Response(
            JSON.stringify({
              error,
              error_description: "synthetic-private-detail",
            }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          )
        : original(r),
    );
    const result = await f.finish(s);
    messages.push(await result.text());
    expect(
      f.transport.mock.calls.some(([r]) => r.url.includes("/signup")),
    ).toBe(false);
    expect(f.sessions.size).toBe(0);
  }
  expect(new Set(messages).size).toBe(1);
  expect(messages[0]).toBe('{"error":"AUTHENTICATION_FAILED"}');
});
it("explicit signup failure never retries as signin or issues a session", async () => {
  const f = chinaFixture(),
    s = await f.send("signup"),
    original = f.transport.getMockImplementation()!;
  f.transport.mockImplementation(async (r) =>
    r.url.includes("/signup")
      ? new Response(JSON.stringify({ error: "account_exists" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        })
      : original(r),
  );
  expect((await f.finish(s)).status).toBe(400);
  expect(f.transport.mock.calls.some(([r]) => r.url.includes("/signin"))).toBe(
    false,
  );
  expect(f.sessions.size).toBe(0);
});
it("challenge expiration and tampering fail without invoking verification", async () => {
  for (const kind of ["expiry", "ciphertext", "deployment"]) {
    const f = chinaFixture(),
      s = await f.send(),
      r = [...f.challenges.values()][0];
    if (kind === "expiry") r.expires_at = "2000-01-01T00:00:00Z";
    else if (kind === "ciphertext") r.ciphertext = "\\xff";
    else r.environment_id = "foreign";
    const calls = f.transport.mock.calls.length;
    expect((await f.finish(s)).status).toBe(400);
    expect(f.transport).toHaveBeenCalledTimes(calls);
  }
});
it("session creation failure cannot leave a reusable challenge or issue a cookie", async () => {
  const f = chinaFixture(),
    s = await f.send();
  f.setSqlFailure("create_session_envelope");
  const result = await f.finish(s);
  expect(result.status).toBe(400);
  expect(result.headers.getSetCookie()).toHaveLength(0);
  expect([...f.challenges.values()][0].state).toBe("consumed");
  expect((await f.finish(s)).status).toBe(400);
});
it("cross-environment verified identity is refused before provisioning", async () => {
  const f = chinaFixture(),
    s = await f.send();
  const original = f.transport.getMockImplementation()!;
  f.transport.mockImplementation(async (r) =>
    r.url.includes("/introspect")
      ? new Response(
          JSON.stringify({
            token_type: "Bearer",
            client_id: "foreign",
            sub: "fictional-subject",
            scope: "user",
          }),
          { headers: { "Content-Type": "application/json" } },
        )
      : original(r),
  );
  expect((await f.finish(s)).status).toBe(400);
  expect(f.provisionChina).not.toHaveBeenCalled();
});
it("consent gates remain independent and account deletion rejects an existing session", async () => {
  const f = chinaFixture(),
    result = await f.finish(await f.send()),
    header = f.sessionHeader(result);
  const [owner, snapshot] = [...f.snapshots.entries()][0];
  snapshot.account!.adultConfirmedAt = { seconds: 1, nanoseconds: 0 };
  snapshot.productConsent = {
    consentId: CURRENT_PRODUCT_CONSENT_ID,
    acceptedAt: { seconds: 1, nanoseconds: 0 },
    locale: "zh-CN",
    privacyAccepted: true,
    privacyVersion: CONSENT_VERSIONS.privacy,
    productBoundaryAccepted: true,
    productBoundaryVersion: CONSENT_VERSIONS.productBoundary,
  };
  const status = await f.handlers.session(f.req("session", undefined, header));
  expect(await status.json()).toMatchObject({
    hasProductAccess: true,
    hasAiAccess: false,
  });
  expect(f.getAccessSnapshot).toHaveBeenLastCalledWith({ appUserId: owner });
  const handle = header.slice(header.indexOf("=") + 1);
  await expect(f.service.authorize(handle)).resolves.toEqual({
    appUserId: owner,
  });
  await expect(f.service.authorize(handle, true)).rejects.toThrow("INVALID");
  snapshot.account!.status = "deletion_requested";
  expect(
    (await f.handlers.session(f.req("session", undefined, header))).status,
  ).toBe(400);
});
it("logout requires session CSRF and revokes only the current session", async () => {
  const f = chinaFixture(),
    a = await f.finish(await f.send()),
    b = await f.finish(await f.send());
  const body = (await a.json()) as { csrf: string },
    header = f.sessionHeader(a);
  expect(
    (await f.handlers.logout(f.req("logout", undefined, header))).status,
  ).toBe(400);
  expect(
    (await f.handlers.logout(f.req("logout", undefined, header, body.csrf)))
      .status,
  ).toBe(200);
  expect(
    (await f.handlers.session(f.req("session", undefined, header))).status,
  ).toBe(400);
  expect(
    (await f.handlers.session(f.req("session", undefined, f.sessionHeader(b))))
      .status,
  ).toBe(200);
});
it("session touch preserves owner and uses the isolated session token", async () => {
  const f = chinaFixture(),
    response = await f.finish(await f.send()),
    body = (await response.json()) as { csrf: string };
  expect(
    (
      await f.handlers.touch(
        f.req("touch", undefined, f.sessionHeader(response), body.csrf),
      )
    ).status,
  ).toBe(200);
  expect(
    f.sql.call.mock.calls.some(
      ([role, fn]) => role === "gateway" && fn === "touch_bound_session",
    ),
  ).toBe(true);
});
it("strict inputs reject browser-selected appUserId, issuer, verification token and intent override", async () => {
  for (const key of ["appUserId", "issuer", "verificationToken", "intent"]) {
    const f = chinaFixture(),
      s = await f.send();
    const response = await f.handlers.verify(
      f.req(
        "verify",
        { challenge: s.challenge, code: "123456", [key]: "forged" },
        s.cookie,
        s.csrf,
      ),
    );
    expect(response.status).toBe(400);
    expect(f.provisionChina).not.toHaveBeenCalled();
  }
});
it("factory cannot activate Firebase or reuse cryptographic purpose keys", () => {
  const f = chinaFixture();
  expect(() =>
    createIsolatedChinaAuth({
      ...f.options,
      config: {
        provider: "firebase",
        dataBackend: "firestore",
        projectId: "fictional",
        issuer: "https://securetoken.google.com/fictional",
      },
    }),
  ).toThrow("CONFIGURATION");
  expect(() =>
    createIsolatedChinaAuth({
      ...f.options,
      keys: { ...f.options.keys, hmac: f.options.keys.session },
    }),
  ).toThrow("CONFIGURATION");
});
it("CSRF expires, is deployment/purpose-bound, and duplicate cookies fail closed", () => {
  let now = 1000;
  const key = randomBytes(32),
    a = new ChinaRequestSecurity(origin, "A", key, () => now),
    b = new ChinaRequestSecurity(origin, "B", key, () => now),
    h = opaque(),
    token = a.csrf(h, "prelogin");
  const req = new Request(origin, {
    headers: { origin, "x-mindtrace-csrf": token },
  });
  expect(() => a.verify(req, h, "prelogin")).not.toThrow();
  expect(() => a.verify(req, h, "session")).toThrow("INVALID");
  expect(() => b.verify(req, h, "prelogin")).toThrow("INVALID");
  now += 601;
  expect(() => a.verify(req, h, "prelogin")).toThrow("INVALID");
  expect(() =>
    cookie(
      new Request(origin, {
        headers: { cookie: `${sessionCookie}=${h}; ${sessionCookie}=${h}` },
      }),
      sessionCookie,
    ),
  ).toThrow("INVALID");
  expect(() =>
    cookie(
      new Request(origin, { headers: { cookie: `${preloginCookie}=${h}` } }),
      sessionCookie,
    ),
  ).toThrow("INVALID");
});
it("same email never merges distinct provider subjects; repeat verified subject keeps its mapping", async () => {
  const f = chinaFixture();
  await f.finish(await f.send());
  await f.finish(await f.send());
  expect(f.snapshots.size).toBe(1);
  f.setSubject("fictional-other-subject");
  await f.finish(await f.send());
  expect(f.snapshots.size).toBe(2);
  expect(new Set([...f.sessions.values()].map((r) => r.appUserId)).size).toBe(
    2,
  );
});
it("challenge AEAD rejects changed bindings, wrong key and tampered tag", () => {
  const c = new ChallengeCipher("v1", randomBytes(32)),
    binding = {
      handleHash: "ab".repeat(32),
      preloginHash: "bc".repeat(32),
      addressHmac: "cd".repeat(32),
      environmentId: "fictional",
      clientId: "fictional-client",
      purpose: "signup" as const,
    },
    payload = {
      email: "fictional@example.invalid",
      intent: "signup" as const,
      defaults: { locale: "en" as const, timeZone: "Asia/Shanghai" },
      verificationId: null,
      validUntil: 9999,
    },
    e = c.encrypt(payload, binding);
  expect(c.decrypt(e, binding)).toEqual(payload);
  expect(() =>
    c.decrypt(e, { ...binding, preloginHash: "de".repeat(32) }),
  ).toThrow("INVALID");
  expect(() =>
    new ChallengeCipher("v1", randomBytes(32)).decrypt(e, binding),
  ).toThrow("INVALID");
  e.tag[0] ^= 1;
  expect(() => c.decrypt(e, binding)).toThrow("INVALID");
});
it("no plaintext email, OTP, tokens or original provider errors enter SQL or logs", async () => {
  const f = chinaFixture(),
    log = vi.spyOn(console, "log"),
    info = vi.spyOn(console, "info"),
    error = vi.spyOn(console, "error");
  await f.finish(await f.send("signup"));
  const sql = JSON.stringify(f.sql.call.mock.calls);
  for (const value of [
    "fictional@example.invalid",
    "123456",
    "fictional-verification-id",
    "fictional-verification-token",
    "fictional-access-",
    "fictional-refresh-",
  ])
    expect(sql).not.toContain(value);
  expect(log).not.toHaveBeenCalled();
  expect(info).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});
