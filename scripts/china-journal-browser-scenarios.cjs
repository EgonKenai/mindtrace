module.exports = async ({
  browser,
  context,
  page,
  flow,
  backend,
  origin,
  step,
  assert,
}) => {
  const others = [],
    created = new Set();
  const base = {
    mood: 5,
    stress: 4,
    energy: 6,
    sleepHours: 7.5,
    sleepQuality: 7,
    eventTags: ["study"],
    note: "虚构日记🙂",
    occurredAt: "2026-11-21T16:30:00.123Z",
  };
  const raw = (c, action, data, headers = {}) =>
    c.request.post(`${origin}/api/cn/journal/${action}`, {
      data,
      headers: { Origin: origin, ...headers },
      maxRedirects: 0,
    });
  const session = async (c) => {
    const r = await c.request.post(`${origin}/api/cn/auth/session`, {
      headers: { Origin: origin },
      maxRedirects: 0,
    });
    assert.equal(r.status(), 200);
    return r.json();
  };
  const call = async (c, action, data, extra = {}) =>
    raw(c, action, data, {
      "x-mindtrace-csrf": (await session(c)).csrf,
      ...extra,
    });
  const create = async (input) => {
    const r = await call(context, "create", input);
    assert.equal(r.status(), 201);
    const e = (await r.json()).data.entry;
    created.add(e.id);
    return e;
  };
  const make = async () => {
    const c = await browser.newContext({
      baseURL: origin,
      ignoreHTTPSErrors: true,
      timezoneId: "Asia/Shanghai",
      viewport: { width: 390, height: 844 },
    });
    await c.route("**/*", (r) =>
      new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
    );
    others.push(c);
    return { c, p: await c.newPage() };
  };
  let entry, firstCursor;
  try {
    await step("journal_anonymous_and_empty_history", async () => {
      const anonymous = await make();
      await anonymous.p.goto(origin + "/cn/auth/history");
      await anonymous.p.waitForURL(origin + "/cn/auth/login");
      assert.equal((await raw(anonymous.c, "list", {})).status(), 400);
      await page.goto(origin + "/cn/auth/history");
      await page
        .getByText("还没有日记，先记录今天的状态吧。", { exact: false })
        .waitFor();
    });
    await step("journal_browser_create_without_ai_consent", async () => {
      assert.equal((await session(context)).hasAiAccess, false);
      await page.goto(origin + "/cn/auth/today");
      await page.getByRole("checkbox", { name: "学习", exact: true }).check();
      await page.getByLabel("日记正文（可选）").fill(base.note);
      await page
        .getByLabel("发生时间", { exact: true })
        .fill("2026-11-22T00:30");
      await page.getByRole("button", { name: "保存记录", exact: true }).click();
      await page.waitForURL(/\/cn\/auth\/entries\/[^/]+$/);
      await page.getByText(base.note, { exact: true }).waitFor();
      const id = new URL(page.url()).pathname.split("/").at(-1);
      const r = await call(context, "get", { entryId: id });
      assert.equal(r.status(), 200);
      entry = (await r.json()).data.entry;
      created.add(entry.id);
      assert.equal(entry.localDate, "2026-11-22");
      assert.equal(entry.timeZone, "Asia/Shanghai");
      assert.equal(entry.revision, 1);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    });
    await step(
      "journal_nanoseconds_and_browser_text_edit_snapshot",
      async () => {
        const handle = (await context.cookies()).find(
          (c) => c.name === "__Host-mindtrace-cn-session",
        ).value;
        const access = await flow.service.access(handle);
        await backend.preciseJournal(access.scope, entry.id);
        await page.reload();
        await page
          .getByRole("button", { name: "修改记录", exact: true })
          .click();
        await page.getByLabel("日记正文（可选）").fill("仅修改虚构正文🙂");
        await page
          .getByRole("button", { name: "保存修改", exact: true })
          .click();
        await page
          .getByRole("status")
          .filter({ hasText: "记录已保存" })
          .waitFor();
        const r = await call(context, "get", { entryId: entry.id });
        const updated = (await r.json()).data.entry;
        assert.equal(updated.revision, 3);
        assert.equal(updated.localDate, entry.localDate);
        assert.equal(updated.timeZone, entry.timeZone);
        assert.ok(updated.occurredAt.endsWith(".987654321Z"));
      },
    );
    await step("journal_dates_unicode_and_strict_validation", async () => {
      const long = await create({ ...base, note: "🙂".repeat(5000) });
      assert.equal(Array.from(long.note).length, 5000);
      assert.equal(long.localDate, "2026-11-22");
      for (const patch of [
        { note: "🙂".repeat(5001) },
        { note: "\u0000" },
        { note: "\ud800" },
        { eventTags: [] },
        { eventTags: ["study", "study"] },
        { mood: 0 },
        { occurredAt: "2026-02-30T00:00:00Z" },
        { uid: "forged-owner" },
      ])
        assert.equal(
          (await call(context, "create", { ...base, ...patch })).status(),
          400,
        );
      const changed = await call(context, "update", {
        entryId: entry.id,
        input: { occurredAt: "2026-11-22T18:00:00Z" },
      });
      assert.equal(changed.status(), 200);
      assert.equal((await changed.json()).data.entry.localDate, "2026-11-23");
    });
    await step("journal_real_keyset_pagination_and_history_ui", async () => {
      for (let i = 0; i < 10; i++)
        await create({ ...base, note: `fictional-page-${i}` });
      const r = await call(context, "list", { limit: 10 });
      const first = (await r.json()).data;
      assert.equal(first.entries.length, 10);
      assert.ok(first.nextCursor);
      firstCursor = first.nextCursor;
      const next = (
        await (
          await call(context, "list", { limit: 10, cursor: firstCursor })
        ).json()
      ).data;
      assert.equal(
        new Set([...first.entries, ...next.entries].map((e) => e.id)).size,
        12,
      );
      assert.equal(next.nextCursor, null);
      await page.goto(origin + "/cn/auth/history");
      await page.getByRole("button", { name: "加载更多", exact: true }).click();
      await page
        .getByRole("button", { name: "加载更多", exact: true })
        .waitFor({ state: "detached" });
      assert.equal(
        await page
          .locator('section.journal-page li a[href^="/cn/auth/entries/"]')
          .count(),
        12,
      );
    });
    await step("journal_parallel_http_updates_increment_revision", async () => {
      const before = (
        await (await call(context, "get", { entryId: entry.id })).json()
      ).data.entry;
      const results = await Promise.all(
        ["fictional-parallel-a", "fictional-parallel-b"].map((note) =>
          call(context, "update", { entryId: entry.id, input: { note } }),
        ),
      );
      for (const result of results) assert.equal(result.status(), 200);
      const revisions = await Promise.all(
        results.map(async (r) => (await r.json()).data.entry.revision),
      );
      assert.deepEqual(
        revisions.sort((a, b) => a - b),
        [before.revision + 1, before.revision + 2],
      );
      assert.equal(
        (await (await call(context, "get", { entryId: entry.id })).json()).data
          .entry.revision,
        before.revision + 2,
      );
    });
    const b = await make();
    let bHandle, bCsrf;
    await step(
      "journal_pending_consent_then_cross_user_rejection",
      async () => {
        const auth = (action, data, headers = {}) =>
          b.c.request.post(`${origin}/api/cn/auth/${action}`, {
            data,
            headers: { Origin: origin, ...headers },
            maxRedirects: 0,
          });
        const csrf = (await (await auth("begin")).json()).csrf;
        const sent = await auth(
          "send",
          {
            email: "journal-other@example.invalid",
            intent: "signup",
            defaults: { locale: "zh-CN", timeZone: "Asia/Shanghai" },
          },
          { "x-mindtrace-csrf": csrf },
        );
        assert.equal(sent.status(), 200);
        assert.equal(
          (
            await auth(
              "verify",
              { challenge: (await sent.json()).challenge, code: "123456" },
              { "x-mindtrace-csrf": csrf },
            )
          ).status(),
          200,
        );
        assert.equal((await call(b.c, "list", {})).status(), 403);
        await b.p.goto(origin + "/cn/auth/today");
        await b.p.waitForURL(origin + "/cn/auth/onboarding");
        bCsrf = (await session(b.c)).csrf;
        assert.equal(
          (
            await auth(
              "consent",
              {
                adultConfirmed: true,
                privacyAccepted: true,
                productBoundaryAccepted: true,
                aiProcessingAccepted: false,
                locale: "zh-CN",
                timeZone: "Asia/Shanghai",
              },
              { "x-mindtrace-csrf": bCsrf },
            )
          ).status(),
          200,
        );
        for (const action of ["get", "delete", "update"]) {
          const r = await call(b.c, action, {
            entryId: entry.id,
            ...(action === "update" ? { input: { note: "forged" } } : {}),
          });
          assert.equal(r.status(), 404);
          assert.deepEqual(await r.json(), { error: { code: "NOT_FOUND" } });
        }
        assert.equal(
          (await call(b.c, "list", { cursor: firstCursor })).status(),
          400,
        );
        assert.equal(
          (await (await call(b.c, "list", {})).json()).data.entries.length,
          0,
        );
        bHandle = (await b.c.cookies()).find(
          (c) => c.name === "__Host-mindtrace-cn-session",
        ).value;
      },
    );
    await step(
      "journal_origin_csrf_and_firebase_cookie_isolation",
      async () => {
        assert.equal((await raw(context, "list", {})).status(), 400);
        assert.equal(
          (
            await call(
              context,
              "list",
              {},
              { Origin: "https://attacker.invalid" },
            )
          ).status(),
          400,
        );
        const f = await make();
        await f.c.addCookies([
          {
            name: "__session",
            value: "fictional-firebase-cookie",
            url: origin,
            secure: true,
            httpOnly: true,
            sameSite: "Strict",
          },
        ]);
        assert.equal((await raw(f.c, "list", {})).status(), 400);
      },
    );
    await step("journal_database_fault_safe_failure_no_fallback", async () => {
      backend.journalFailure(true);
      try {
        const r = await call(context, "list", {});
        assert.equal(r.status(), 503);
        assert.deepEqual(await r.json(), { error: { code: "UNAVAILABLE" } });
        await page.goto(origin + "/cn/auth/history");
        await page.getByRole("alert").waitFor();
      } finally {
        backend.journalFailure(false);
      }
    });
    await step(
      "journal_expired_session_denied_using_owned_time_fixture",
      async () => {
        const expired = await make();
        const auth = (action, data, headers = {}) =>
          expired.c.request.post(`${origin}/api/cn/auth/${action}`, {
            data,
            headers: { Origin: origin, ...headers },
            maxRedirects: 0,
          });
        const csrf = (await (await auth("begin")).json()).csrf;
        const sent = await auth(
          "send",
          {
            email: "journal-other@example.invalid",
            intent: "signin",
            defaults: { locale: "zh-CN", timeZone: "Asia/Shanghai" },
          },
          { "x-mindtrace-csrf": csrf },
        );
        assert.equal(sent.status(), 200);
        assert.equal(
          (
            await auth(
              "verify",
              { challenge: (await sent.json()).challenge, code: "123456" },
              { "x-mindtrace-csrf": csrf },
            )
          ).status(),
          200,
        );
        const s = await session(expired.c),
          h = (await expired.c.cookies()).find(
            (c) => c.name === "__Host-mindtrace-cn-session",
          ).value;
        await backend.expireOwnedSession(await flow.sessions.read(h));
        assert.equal(
          (
            await raw(expired.c, "list", {}, { "x-mindtrace-csrf": s.csrf })
          ).status(),
          401,
        );
        await expired.p.goto(origin + "/cn/auth/history");
        await expired.p.waitForURL(origin + "/cn/auth/login");
      },
    );
    await step(
      "journal_deleted_account_and_revoked_session_denied",
      async () => {
        const access = await flow.service.access(bHandle);
        await backend.deleteOwner(access.scope.appUserId);
        assert.equal(
          (await raw(b.c, "list", {}, { "x-mindtrace-csrf": bCsrf })).status(),
          401,
        );
        await b.p.goto(origin + "/cn/auth/history");
        await b.p.waitForURL(origin + "/cn/auth/login");
      },
    );
    await step("statistics_browser_periods_and_local_summary", async () => {
      await create({ ...base, occurredAt: new Date().toISOString(), mood: 8 });
      await create({ ...base, occurredAt: new Date().toISOString(), mood: 4 });
      assert.equal((await session(context)).hasAiAccess, false);
      const csrf = (await session(context)).csrf;
      for (const days of [7, 30]) {
        const result = await context.request.post(
          `${origin}/api/cn/statistics`,
          {
            data: { days },
            headers: { Origin: origin, "x-mindtrace-csrf": csrf },
          },
        );
        assert.equal(result.status(), 200);
        const { data } = await result.json();
        assert.equal(data.daily.length, days);
        assert.ok(data.current.entryCount >= 2);
        assert.ok(
          data.current.tags.some((t) => t.tag === "study" && t.count >= 2),
        );
        assert.ok(data.daily.some((d) => d.entryCount >= 2));
      }
      const denied = await context.request.post(`${origin}/api/cn/statistics`, {
        data: { days: 7, uid: "fictional-other" },
        headers: { Origin: origin, "x-mindtrace-csrf": csrf },
      });
      assert.equal(denied.status(), 400);
      const csrfDenied = await context.request.post(
        `${origin}/api/cn/statistics`,
        {
          data: { days: 7 },
          headers: { Origin: origin },
        },
      );
      assert.equal(csrfDenied.status(), 400);
      await page.goto(origin + "/cn/auth/trends");
      await page
        .getByRole("heading", { name: "周期摘要", exact: true })
        .waitFor();
      await page.getByRole("button", { name: "最近 30 天" }).click();
      await page
        .getByRole("heading", { name: "周期摘要", exact: true })
        .waitFor();
      for (const width of [390, 768, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
      }
    });
    await step("journal_browser_delete_and_owned_fixture_cleanup", async () => {
      await page.goto(`${origin}/cn/auth/entries/${entry.id}`);
      await page.getByRole("button", { name: "删除记录", exact: true }).click();
      await page.getByRole("dialog").waitFor();
      await page.getByRole("button", { name: "确认删除", exact: true }).click();
      await page.waitForURL(origin + "/cn/auth/history");
      created.delete(entry.id);
      assert.equal(
        (await call(context, "get", { entryId: entry.id })).status(),
        404,
      );
      for (const id of created)
        assert.equal(
          (await call(context, "delete", { entryId: id })).status(),
          200,
        );
      assert.equal(
        (await (await call(context, "list", {})).json()).data.entries.length,
        0,
      );
      const s = await session(context),
        h = (await context.cookies()).find(
          (c) => c.name === "__Host-mindtrace-cn-session",
        ).value;
      await context.request.post(`${origin}/api/cn/auth/logout`, {
        headers: { Origin: origin, "x-mindtrace-csrf": s.csrf },
        maxRedirects: 0,
      });
      assert.equal(
        (
          await raw(
            context,
            "list",
            {},
            {
              Cookie: `__Host-mindtrace-cn-session=${h}`,
              "x-mindtrace-csrf": s.csrf,
            },
          )
        ).status(),
        401,
      );
      await page.goto(origin + "/cn/auth/today");
      await page.waitForURL(origin + "/cn/auth/login");
    });
  } finally {
    for (const c of others) await c.close();
  }
};
