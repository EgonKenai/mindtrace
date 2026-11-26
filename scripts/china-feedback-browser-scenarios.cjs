module.exports = async ({
  page,
  context,
  flow,
  backend,
  feedback,
  origin,
  step,
  assert,
}) => {
  let scope, id;
  const session = async () => {
    const r = await context.request.post(origin + "/api/cn/auth/session", {
      headers: { Origin: origin },
    });
    assert.equal(r.status(), 200);
    return r.json();
  };
  const call = async (action, data) =>
    context.request.post(origin + "/api/cn/" + action, {
      headers: { Origin: origin, "x-mindtrace-csrf": (await session()).csrf },
      data,
    });
  const input = {
    mood: 5,
    stress: 4,
    energy: 5,
    sleepHours: 7,
    sleepQuality: 5,
    eventTags: ["study"],
    note: "虚构的学习与休息记录。",
    occurredAt: new Date().toISOString(),
  };
  await step("feedback_signup_without_ai_and_denied", async () => {
    await page.goto(origin + "/cn/auth/register");
    await page
      .getByLabel("邮箱", { exact: true })
      .fill("fictional-feedback@example.invalid");
    await page.getByRole("button", { name: "获取验证码" }).click();
    await page.getByLabel("六位验证码").fill("123456");
    await page.getByRole("button", { name: "确认验证码" }).click();
    await page.waitForURL(origin + "/cn/auth/onboarding");
    for (const label of [
      "我已年满 18 周岁",
      "我已阅读并接受隐私说明",
      "我理解这不是医疗诊断或治疗工具",
    ])
      await page.getByLabel(label).check();
    await page.getByRole("button", { name: "继续", exact: true }).click();
    await page.waitForURL(origin + "/cn/auth/overview");
    const handle = (await context.cookies()).find(
      (c) => c.name === "__Host-mindtrace-cn-session",
    ).value;
    scope = (await flow.service.access(handle)).scope;
    const r = await call("journal/create", input);
    assert.equal(r.status(), 201);
    id = (await r.json()).data.entry.id;
    assert.equal(
      (await call("feedback/generate", { entryId: id })).status(),
      403,
    );
    assert.equal(feedback.calls(), 0);
  });
  await step("feedback_generate_read_reload_and_no_duplicate", async () => {
    await backend.options.accounts.recordAiProcessingConsent(scope, {
      accepted: true,
      locale: "zh-CN",
    });
    await page.goto(`${origin}/cn/auth/entries/${id}`);
    await page
      .getByRole("button", { name: "生成 AI 反思", exact: true })
      .click();
    await page
      .getByText("这条记录可能反映了今天的状态变化。", { exact: true })
      .waitFor();
    assert.equal(feedback.calls(), 1);
    await page.reload();
    await page
      .getByText("这条记录可能反映了今天的状态变化。", { exact: true })
      .waitFor();
    assert.equal(
      (await call("feedback/generate", { entryId: id })).status(),
      200,
    );
    assert.equal(feedback.calls(), 1);
  });
  await step(
    "feedback_second_verified_user_cannot_access_first_user",
    async () => {
      const other = await context.browser().newContext({
        baseURL: origin,
        ignoreHTTPSErrors: true,
        viewport: { width: 390, height: 844 },
      });
      try {
        await other.route("**/*", (r) =>
          new URL(r.request().url()).origin === origin
            ? r.continue()
            : r.abort(),
        );
        const p = await other.newPage();
        await p.goto(origin + "/cn/auth/register");
        await p
          .getByLabel("邮箱", { exact: true })
          .fill("fictional-feedback-other@example.invalid");
        await p.getByRole("button", { name: "获取验证码" }).click();
        await p.getByLabel("六位验证码").fill("123456");
        await p.getByRole("button", { name: "确认验证码" }).click();
        await p.waitForURL(origin + "/cn/auth/onboarding");
        for (const label of [
          "我已年满 18 周岁",
          "我已阅读并接受隐私说明",
          "我理解这不是医疗诊断或治疗工具",
        ])
          await p.getByLabel(label).check();
        await p.getByRole("checkbox", { name: /允许使用记录/ }).check();
        await p.getByRole("button", { name: "继续", exact: true }).click();
        await p.waitForURL(origin + "/cn/auth/overview");
        const s = await other.request.post(origin + "/api/cn/auth/session", {
          headers: { Origin: origin },
        });
        assert.equal(s.status(), 200);
        const state = await s.json();
        assert.equal(state.hasAiAccess, true);
        const before = feedback.calls();
        for (const action of ["read", "generate"])
          assert.equal(
            (
              await other.request.post(origin + "/api/cn/feedback/" + action, {
                data: { entryId: id },
                headers: { Origin: origin, "x-mindtrace-csrf": state.csrf },
              })
            ).status(),
            403,
          );
        assert.equal(feedback.calls(), before);
      } finally {
        await other.close();
      }
    },
  );
  await step("feedback_revision_withdrawal_and_failure", async () => {
    assert.equal(
      (
        await call("journal/update", {
          entryId: id,
          input: { note: "虚构的第二个版本。" },
        })
      ).status(),
      200,
    );
    await page.reload();
    await page
      .getByRole("button", { name: "生成 AI 反思", exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByText("这条记录可能反映了今天的状态变化。", { exact: true })
        .count(),
      0,
    );
    await backend.options.accounts.recordAiProcessingConsent(scope, {
      accepted: false,
      locale: "zh-CN",
    });
    assert.equal((await call("feedback/read", { entryId: id })).status(), 403);
    assert.equal(
      (await call("feedback/generate", { entryId: id })).status(),
      403,
    );
    await page.reload();
    await page.getByText(/暂时无法提供反思/).waitFor();
    await backend.options.accounts.recordAiProcessingConsent(scope, {
      accepted: true,
      locale: "zh-CN",
    });
    feedback.fail(true);
    await page.reload();
    await page
      .getByRole("button", { name: "生成 AI 反思", exact: true })
      .click();
    await page.getByText(/本次生成已受理或结果尚未确认/).waitFor();
    feedback.fail(false);
    const before = feedback.calls();
    await call("feedback/generate", { entryId: id });
    assert.equal(feedback.calls(), before);
  });
  await step("feedback_delete_denies_and_real_database_behaviors", async () => {
    assert.equal((await call("journal/delete", { entryId: id })).status(), 200);
    assert.equal((await call("feedback/read", { entryId: id })).status(), 403);
    const fresh = await call("journal/create", input);
    assert.equal(fresh.status(), 201);
    const entry = (await fresh.json()).data.entry;
    const checks = await backend.feedbackIntegration(scope, entry.id);
    for (const check of checks) assert.equal(check.passed, true);
    // Named lock assertion is backed by pg_blocking_pids, not a timing guess.
    assert.equal(
      checks.find((c) => c.name === "claim_two_connections").lockWaitObserved,
      true,
    );
  });
};
