module.exports = async ({
  browser,
  context,
  page,
  api,
  flow,
  mock,
  backend,
  origin,
  step,
  assert,
}) => {
  const contextList = [];
  const sessionName = "__Host-mindtrace-cn-session",
    preName = "__Host-mindtrace-cn-prelogin";
  const make = async () => {
    const c = await browser.newContext({
      baseURL: origin,
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 844 },
    });
    await c.route("**/*", (r) =>
      new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
    );
    contextList.push(c);
    return { c, p: await c.newPage() };
  };
  const request = (c, action, data, headers = {}) =>
    c.request.post(`${origin}/api/cn/auth/${action}`, {
      data,
      headers: { Origin: origin, ...headers },
    });
  const handle = async (c) =>
    (await c.cookies()).find((v) => v.name === sessionName)?.value;
  async function send(p, c, intent, email) {
    await p.goto(
      `${origin}/cn/auth/${intent === "signup" ? "register" : "login"}`,
    );
    await p.getByLabel("邮箱", { exact: true }).fill(email);
    const begin = p.waitForResponse(
      (r) =>
        r.url() === origin + "/api/cn/auth/begin" &&
        r.request().method() === "POST",
    );
    const sent = p.waitForResponse(
      (r) =>
        r.url() === origin + "/api/cn/auth/send" &&
        r.request().method() === "POST",
    );
    await p.getByRole("button", { name: "获取验证码" }).click();
    const csrf = (await (await begin).json()).csrf;
    const result = await sent;
    assert.equal(result.status(), 200);
    const challenge = (await result.json()).challenge;
    await p.getByLabel("六位验证码").waitFor();
    return {
      csrf,
      challenge,
      pre: (await c.cookies()).find((v) => v.name === preName).value,
    };
  }
  async function finish(p) {
    await p.getByLabel("六位验证码").fill("123456");
    await p.getByRole("button", { name: "确认验证码" }).click();
  }
  async function consent(p) {
    for (const label of [
      "我已年满 18 周岁",
      "我已阅读并接受隐私说明",
      "我理解这不是医疗诊断或治疗工具",
    ])
      await p.getByLabel(label).check();
    assert.equal(
      await p.getByRole("checkbox", { name: /允许使用记录/ }).isChecked(),
      false,
    );
    await p.getByRole("button", { name: "继续", exact: true }).click();
    await p.waitForURL(origin + "/cn/auth/overview");
  }
  try {
    await step("anonymous_protected_redirect", async () => {
      await page.goto(origin + "/cn/auth/overview");
      await page.waitForURL(origin + "/cn/auth/login");
    });
    let replay;
    await step("browser_signup_and_basic_consent_without_ai", async () => {
      replay = await send(page, context, "signup", "browser-a@example.invalid");
      await finish(page);
      await page.waitForURL(origin + "/cn/auth/onboarding");
      await consent(page);
      const state = await (await api("session")).json();
      assert.equal(state.hasProductAccess, true);
      assert.equal(state.hasAiAccess, false);
    });
    await step("actual_secure_cookie", async () => {
      const c = (await context.cookies()).find((v) => v.name === sessionName);
      assert.ok(
        c &&
          c.secure &&
          c.httpOnly &&
          c.sameSite === "Strict" &&
          c.path === "/",
      );
      assert.ok(
        !(await page.evaluate(() => document.cookie)).includes(sessionName),
      );
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    });
    const a2 = await make();
    await step("browser_existing_signin", async () => {
      await send(a2.p, a2.c, "signin", "browser-a@example.invalid");
      await finish(a2.p);
      await a2.p.waitForURL(origin + "/cn/auth/overview");
    });
    await step("csrf_and_origin_rejected", async () => {
      assert.equal((await request(a2.c, "touch")).status(), 400);
      const state = await (await request(a2.c, "session")).json();
      assert.equal(
        (
          await request(a2.c, "touch", undefined, {
            "x-mindtrace-csrf": state.csrf,
            Origin: "https://attacker.invalid",
          })
        ).status(),
        400,
      );
    });
    await step("consumed_otp_replay_rejected", async () => {
      const response = await api(
        "verify",
        { challenge: replay.challenge, code: "123456" },
        { Cookie: `${preName}=${replay.pre}`, "x-mindtrace-csrf": replay.csrf },
      );
      assert.equal(response.status(), 400);
    });
    const absent = await make();
    await step("explicit_signin_does_not_register", async () => {
      const before = mock.counts.signup;
      await send(absent.p, absent.c, "signin", "unregistered@example.invalid");
      await finish(absent.p);
      await absent.p
        .getByRole("status")
        .filter({ hasText: "暂时无法完成" })
        .waitFor();
      assert.equal(mock.counts.signup, before);
      assert.equal(new URL(absent.p.url()).pathname, "/cn/auth/login");
    });
    const duplicate = await make();
    await step("explicit_signup_does_not_signin", async () => {
      const before = mock.counts.signin;
      await send(
        duplicate.p,
        duplicate.c,
        "signup",
        "browser-a@example.invalid",
      );
      await finish(duplicate.p);
      await duplicate.p
        .getByRole("status")
        .filter({ hasText: "暂时无法完成" })
        .waitFor();
      assert.equal(mock.counts.signin, before);
    });
    const wrong = await make();
    await step("wrong_otp_budget_persisted", async () => {
      const saved = await send(
        wrong.p,
        wrong.c,
        "signup",
        "wrong-code@example.invalid",
      );
      const before = mock.counts.verify;
      for (let i = 0; i < 6; i++) {
        const r = await request(
          wrong.c,
          "verify",
          { challenge: saved.challenge, code: "000000" },
          { "x-mindtrace-csrf": saved.csrf },
        );
        assert.equal(r.status(), 400);
      }
      assert.equal(mock.counts.verify - before, 5);
      assert.equal(await backend.failedAttempts(saved.challenge), 5);
    });
    const limited = await make();
    await step("shared_send_rate_limit", async () => {
      const r = await request(limited.c, "begin"),
        csrf = (await r.json()).csrf;
      for (let i = 0; i < 6; i++) {
        const response = await request(
          limited.c,
          "send",
          {
            email: "rate-limited@example.invalid",
            intent: "signup",
            defaults: { locale: "zh-CN", timeZone: "Asia/Shanghai" },
          },
          { "x-mindtrace-csrf": csrf },
        );
        assert.equal(response.status(), i < 5 ? 200 : 429);
      }
    });
    const other = await make();
    let ownerB;
    await step("browser_cross_user_scope", async () => {
      await send(other.p, other.c, "signup", "browser-b@example.invalid");
      await finish(other.p);
      await other.p.waitForURL(origin + "/cn/auth/onboarding");
      const a = await flow.service.access(await handle(a2.c)),
        b = await flow.service.access(await handle(other.c));
      assert.notEqual(a.scope.appUserId, b.scope.appUserId);
      ownerB = b.scope.appUserId;
      assert.equal(b.hasProductAccess, false);
      assert.equal(a.hasProductAccess, true);
      const csrf = (await (await request(other.c, "session")).json()).csrf;
      assert.equal(
        (
          await request(
            other.c,
            "consent",
            {
              appUserId: a.scope.appUserId,
              adultConfirmed: true,
              privacyAccepted: true,
              productBoundaryAccepted: true,
              aiProcessingAccepted: false,
              locale: "zh-CN",
              timeZone: "Asia/Shanghai",
            },
            { "x-mindtrace-csrf": csrf },
          )
        ).status(),
        400,
      );
      await consent(other.p);
    });
    await step("china_cookie_not_firebase_identity", async () => {
      const response = await context.request.get(origin + "/api/v1/entries", {
        headers: { Origin: origin },
      });
      assert.equal(response.status(), 401);
    });
    const foreign = await make();
    await step("firebase_cookie_name_not_china_identity", async () => {
      await foreign.c.addCookies([
        {
          name: "__session",
          value: "fictional-not-a-real-firebase-token",
          url: origin,
          httpOnly: true,
          secure: true,
          sameSite: "Strict",
        },
      ]);
      assert.equal((await request(foreign.c, "session")).status(), 400);
      await foreign.p.goto(origin + "/cn/auth/overview");
      await foreign.p.waitForURL(origin + "/cn/auth/login");
    });
    await step("deletion_state_revokes_browser_session", async () => {
      await backend.deleteOwner(ownerB);
      await other.p.goto(origin + "/cn/auth/overview");
      await other.p.waitForURL(origin + "/cn/auth/login");
      assert.equal((await request(other.c, "session")).status(), 400);
    });
    await step("logout_invalidates_captured_old_cookie", async () => {
      const old = await handle(a2.c),
        csrf = (await (await request(a2.c, "session")).json()).csrf;
      await a2.p.getByRole("button", { name: "退出登录" }).click();
      await a2.p.waitForURL(origin + "/cn/auth/login");
      assert.equal(
        (
          await request(a2.c, "session", undefined, {
            Cookie: `${sessionName}=${old}`,
          })
        ).status(),
        400,
      );
      assert.equal(
        (
          await request(a2.c, "touch", undefined, {
            Cookie: `${sessionName}=${old}`,
            "x-mindtrace-csrf": csrf,
          })
        ).status(),
        400,
      );
    });
  } finally {
    for (const c of contextList) await c.close();
  }
};
