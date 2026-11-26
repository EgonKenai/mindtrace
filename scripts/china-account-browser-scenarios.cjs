module.exports = async ({ context, backend, origin, step, assert }) => {
  const accountContext = await context.browser().newContext({
    baseURL: origin,
    ignoreHTTPSErrors: true,
    viewport: { width: 390, height: 844 },
    timezoneId: "Asia/Shanghai",
  });
  try {
    await accountContext.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort(),
    );
    const page = await accountContext.newPage();
    const session = async () => {
      const response = await accountContext.request.post(
        origin + "/api/cn/auth/session",
        { headers: { Origin: origin } },
      );
      assert.equal(response.status(), 200);
      return response.json();
    };
    const call = async (action, data, extraHeaders = {}) =>
      accountContext.request.post(origin + "/api/cn/" + action, {
        headers: {
          Origin: origin,
          "x-mindtrace-csrf": (await session()).csrf,
          ...extraHeaders,
        },
        data,
      });

    await step("account_e2e_signup_fresh_session", async () => {
      await page.goto(origin + "/cn/auth/register");
      await page
        .getByLabel("邮箱", { exact: true })
        .fill("fictional-account-e2e@example.invalid");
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
    });

    if (backend.export) {
      await step("account_export_download_and_csrf_guards", async () => {
        const created = await call("journal/create", {
          mood: 6,
          stress: 4,
          energy: 5,
          sleepHours: 7.5,
          sleepQuality: 6,
          eventTags: ["study"],
          note: "虚构的导出验证记录。",
          occurredAt: new Date().toISOString(),
        });
        assert.equal(created.status(), 201);
        const entryId = (await created.json()).data.entry.id;

        const missingCsrf = await accountContext.request.post(
          origin + "/api/cn/account/export",
          {
            headers: { Origin: origin },
            data: {},
          },
        );
        assert.equal(missingCsrf.status(), 400);

        const badOrigin = await accountContext.request.post(
          origin + "/api/cn/account/export",
          {
            headers: {
              Origin: "https://attacker.invalid",
              "x-mindtrace-csrf": (await session()).csrf,
            },
            data: {},
          },
        );
        assert.equal(badOrigin.status(), 400);

        const exported = await call("account/export", { format: "json" });
        assert.equal(exported.status(), 200);
        const headers = exported.headers();
        assert.ok(headers["content-type"]?.includes("application/json"));
        assert.match(
          headers["content-disposition"] ?? "",
          /^attachment; filename="[a-zA-Z0-9-]+\.json"$/,
        );
        assert.equal(headers["cache-control"], "private, no-store");
        assert.equal(headers["x-content-type-options"], "nosniff");

        const payload = await exported.json();
        assert.equal(payload.schemaVersion, 1);
        assert.equal(payload.format, "json");
        assert.equal(payload.region, "china_mainland");
        assert.equal(payload.account?.status, "active");
        assert.ok(Array.isArray(payload.journalEntries));
        assert.ok(payload.journalEntries.some((entry) => entry.id === entryId));
        assert.equal("appUserId" in payload, false);
        assert.equal("email" in (payload.account ?? {}), false);

        const deleted = await call("journal/delete", { entryId });
        assert.equal(deleted.status(), 200);
      });
    }

    if (backend.deletion) {
      await step(
        "account_deletion_status_request_and_session_revoke",
        async () => {
          const missingCsrf = await accountContext.request.post(
            origin + "/api/cn/account/deletion/status",
            {
              headers: { Origin: origin },
              data: {},
            },
          );
          assert.equal(missingCsrf.status(), 400);

          const badOrigin = await accountContext.request.post(
            origin + "/api/cn/account/deletion/status",
            {
              headers: {
                Origin: "https://attacker.invalid",
                "x-mindtrace-csrf": (await session()).csrf,
              },
              data: {},
            },
          );
          assert.equal(badOrigin.status(), 400);

          const initialStatus = await call("account/deletion/status", {});
          assert.equal(initialStatus.status(), 200);
          const statusBody = await initialStatus.json();
          assert.deepEqual(statusBody.data, { hasActiveRequest: false });

          const rejectedConfirm = await call("account/deletion/request", {
            confirmPermanentDeletion: false,
          });
          assert.equal(rejectedConfirm.status(), 400);

          const rejectedCancel = await call("account/deletion/cancel", {
            deletionId: "00000000-0000-4000-8000-000000000001",
          });
          assert.equal(rejectedCancel.status(), 403);

          const requested = await call("account/deletion/request", {
            confirmPermanentDeletion: true,
          });
          assert.equal(requested.status(), 201);
          const requestedBody = await requested.json();
          assert.match(
            requestedBody.data?.deletionId ?? "",
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
          );

          const revokedSession = await accountContext.request.post(
            origin + "/api/cn/auth/session",
            { headers: { Origin: origin } },
          );
          assert.equal(revokedSession.status(), 400);

          const statusAfterRequest = await accountContext.request.post(
            origin + "/api/cn/account/deletion/status",
            {
              headers: { Origin: origin },
              data: {},
            },
          );
          assert.equal(statusAfterRequest.status(), 400);

          if (backend.export) {
            const exportAfterRequest = await accountContext.request.post(
              origin + "/api/cn/account/export",
              {
                headers: { Origin: origin },
                data: {},
              },
            );
            assert.equal(exportAfterRequest.status(), 401);
          }
        },
      );
    }
  } finally {
    await accountContext.close();
  }
};
