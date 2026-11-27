import { expect, test } from "@playwright/test";

const VIEWPORT_WIDTHS = [360, 768, 1280] as const;
const PUBLIC_PAGES = [
  {
    path: "/cn/safety",
    mainId: "cn-safety-main",
    heading: "安全与危机资源",
    otherPath: "/cn/privacy",
  },
  {
    path: "/cn/privacy",
    mainId: "cn-privacy-main",
    heading: "隐私与产品边界说明",
    otherPath: "/cn/safety",
  },
] as const;

const UNVERIFIED_HOTLINE_PATTERN =
  /(?:\b(?:110|119|120|12320|12355|96111)\b|\b(?:400|800|010|021|020|0755)[-\s]?\d{3,8}\b|\b\d{7,12}\b)/;

test("China mainland public safety and privacy pages work unauthenticated across 360/768/1280px with keyboard accessibility", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const forbiddenRequests: string[] = [];

  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    consoleErrors.push(error.message);
  });
  page.on("request", (request) => {
    const url = request.url();
    if (
      /posthog/i.test(url) ||
      url.includes("/api/cn/") ||
      url.includes("/api/v1/")
    ) {
      forbiddenRequests.push(url);
    }
  });

  for (const width of VIEWPORT_WIDTHS) {
    await page.setViewportSize({ width, height: 900 });

    for (const target of PUBLIC_PAGES) {
      const response = await page.goto(target.path, {
        waitUntil: "domcontentloaded",
      });
      expect(response?.status()).toBe(200);

      await expect(page.locator("header")).toBeVisible();
      await expect(page.locator("nav")).toBeVisible();
      await expect(page.locator(`main#${target.mainId}`)).toBeVisible();
      await expect(page.locator("footer")).toBeVisible();
      await expect(
        page.getByRole("heading", { level: 1, name: target.heading }),
      ).toBeVisible();

      // Zero horizontal overflow across 360 / 768 / 1280px.
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      expect(hasOverflow, `${target.path} overflowed at ${width}px`).toBe(
        false,
      );

      // Accessible target height (>= 44px) for primary nav & action links.
      const undersizedLinks = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll<HTMLAnchorElement>(
            ".cn-public-nav a, .cn-public-link-button",
          ),
        )
          .filter((el) => el.getBoundingClientRect().height < 44)
          .map((el) => el.textContent?.trim() ?? el.getAttribute("href")),
      );
      expect(undersizedLinks).toEqual([]);

      // First Tab reaches skip-to-content link and brings it into the viewport.
      await page.keyboard.press("Tab");
      const activeAfterFirstTab = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        const rect = el?.getBoundingClientRect();
        return {
          className: el?.className ?? "",
          href: el?.getAttribute("href") ?? "",
          left: rect?.left ?? -1,
          width: rect?.width ?? 0,
        };
      });
      expect(activeAfterFirstTab.className).toContain("cn-public-skip-link");
      expect(activeAfterFirstTab.href).toBe(`#${target.mainId}`);
      expect(activeAfterFirstTab.left).toBeGreaterThanOrEqual(0);
      expect(activeAfterFirstTab.width).toBeGreaterThan(0);

      // Next Tabs move through top navigation links with visible focus outline.
      await page.keyboard.press("Tab");
      const firstNavFocus = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        const style = el ? window.getComputedStyle(el) : null;
        return {
          tagName: el?.tagName ?? "",
          href: el?.getAttribute("href") ?? "",
          outlineStyle: style?.outlineStyle ?? "none",
        };
      });
      expect(firstNavFocus.tagName).toBe("A");
      expect(firstNavFocus.href).toBe("/cn/safety");
      expect(firstNavFocus.outlineStyle).not.toBe("none");

      // Rendered text must not contain unverified hotline phone numbers.
      const bodyText = await page.locator("body").innerText();
      expect(bodyText).not.toMatch(UNVERIFIED_HOTLINE_PATTERN);
    }
  }

  // Keyboard navigation from /cn/safety to /cn/privacy works without login.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/cn/safety", { waitUntil: "domcontentloaded" });
  await page.locator('.cn-public-nav a[href="/cn/privacy"]').focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/cn\/privacy$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "隐私与产品边界说明" }),
  ).toBeVisible();

  expect(forbiddenRequests).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
