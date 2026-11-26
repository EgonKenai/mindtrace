import { expect, test } from "@playwright/test";
test("closed mock signup, consent, isolated entry and logout", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/cn/auth/register");
  await expect(page.getByRole("heading", { name: "注册" })).toBeVisible();
  await page
    .getByLabel("邮箱", { exact: true })
    .fill("fictional@example.invalid");
  await page.getByRole("button", { name: "获取验证码" }).click();
  await page.getByLabel("六位验证码").fill("123456");
  await page.getByRole("button", { name: "确认验证码" }).click();
  await expect(page).toHaveURL(/\/cn\/auth\/onboarding$/);
  await page.getByLabel("我已年满 18 周岁").check();
  await page.getByLabel("我已阅读并接受隐私说明").check();
  await page.getByLabel("我理解这不是医疗诊断或治疗工具").check();
  await page.getByRole("button", { name: "继续", exact: true }).click();
  await expect(page).toHaveURL(/\/cn\/auth\/overview$/);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("link", { name: "趋势", exact: true }).click();
  await expect(page).toHaveURL(/\/cn\/auth\/trends$/);
  await expect(
    page.getByRole("heading", { name: "趋势与周期摘要" }),
  ).toBeVisible();
  await expect(
    page.getByText("这个周期还没有记录，先记录今天的状态吧。", {
      exact: false,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "最近 30 天" }).click();
  await expect(
    page.getByRole("button", { name: "最近 30 天" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByText("这个周期还没有记录，先记录今天的状态吧。", {
      exact: false,
    }),
  ).toBeVisible();
  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  }
  await page.goto("/cn/auth/overview");
  await page.getByRole("button", { name: "退出登录" }).click();
  await expect(page).toHaveURL(/\/cn\/auth\/login$/);
});
