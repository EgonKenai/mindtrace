import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import ChinaPublicPrivacyPage, {
  metadata as privacyMetadata,
} from "@/app/cn/privacy/page";
import ChinaPublicSafetyPage, {
  metadata as safetyMetadata,
} from "@/app/cn/safety/page";
import { cnPublicPages as t } from "@/i18n/messages/cn-public-pages";

const PUBLIC_FILES = [
  "src/i18n/messages/cn-public-pages.ts",
  "src/app/cn/safety/page.tsx",
  "src/app/cn/privacy/page.tsx",
] as const;

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

function assertKeyboardAndLandmarkAccessibility(
  html: string,
  expectedMainId: string,
  expectedCurrentHref: string,
) {
  expect(html).toContain('lang="zh-CN"');
  expect(html).toContain(`href="#${expectedMainId}"`);
  expect(html).toContain(`id="${expectedMainId}"`);
  expect(html).toContain('tabindex="-1"');

  expect(html).toMatch(/<header\b/);
  expect(html).toMatch(/<nav\b[^>]*aria-label="[^"]+"/);
  expect(html).toMatch(/<main\b/);
  expect(html).toMatch(/<footer\b/);

  const anchorMatches = html.match(/<a\b[^>]*>/g) ?? [];
  const hasCurrentLink = anchorMatches.some(
    (tag) =>
      tag.includes(`href="${expectedCurrentHref}"`) &&
      tag.includes('aria-current="page"'),
  );
  expect(hasCurrentLink).toBe(true);

  // Single <h1> and no skipped heading levels (no <h3>+ without <h2>, only h1 -> h2 used).
  const h1Matches = html.match(/<h1\b/g) ?? [];
  expect(h1Matches).toHaveLength(1);
  expect(html).not.toMatch(/<h[3-6]\b/);

  // No positive tabindex traps, no autofocus, and no raw HTML injection.
  expect(html).not.toMatch(/tabindex="[1-9]/i);
  expect(html).not.toMatch(/\bautofocus\b/i);
}

describe("P2-D China mainland public unauthenticated safety & privacy pages (offline)", () => {
  it("renders /cn/safety without auth, database, or runtime configuration and includes required Chinese guidance", () => {
    const html = renderToStaticMarkup(
      React.createElement(ChinaPublicSafetyPage),
    );

    expect(safetyMetadata.title).toBe("安全与危机资源");
    expect(t.brand).toBe("MindTrace");
    expect(html).toContain(
      '<strong class="cn-public-brand">MindTrace</strong>',
    );
    expect(html).not.toContain("中国大陆版");
    expect(html).not.toContain("国际版");
    expect(html).not.toContain("始终免费 · 无需登录");
    expect(html).toContain(t.safety.title);
    expect(html).toContain(t.safety.availability);
    expect(html).toContain(t.safety.boundaryBanner);
    expect(html).toContain(t.safety.cards.urgent.title);
    expect(html).toContain(t.safety.cards.trustedPerson.title);
    expect(html).toContain(t.safety.cards.professional.title);
    expect(html).toContain(t.safety.cards.professional.verificationNote);
    expect(html).toContain(t.safety.cards.productBoundary.title);
    expect(html).toContain('href="/cn/privacy"');
    expect(html).toContain('href="/cn/auth/login"');
    expect(html).toContain('role="note"');

    assertKeyboardAndLandmarkAccessibility(
      html,
      "cn-safety-main",
      "/cn/safety",
    );
  });

  it("renders /cn/privacy without auth, database, or runtime configuration and states CN isolation & PostHog disabled", () => {
    const html = renderToStaticMarkup(
      React.createElement(ChinaPublicPrivacyPage),
    );

    expect(privacyMetadata.title).toBe("隐私与产品边界说明");
    expect(html).toContain(
      '<strong class="cn-public-brand">MindTrace</strong>',
    );
    expect(html).not.toContain("中国大陆版");
    expect(html).not.toContain("国际版");
    expect(html).not.toContain("始终免费 · 无需登录");
    expect(html).toContain(t.privacy.title);
    expect(html).toContain(t.privacy.availability);
    expect(html).toContain(t.privacy.cards.isolationAndBoundary.title);
    expect(html).toContain(t.privacy.cards.dataMinimization.title);
    expect(html).toContain(t.privacy.cards.aiConsent.title);
    expect(html).toContain(t.privacy.cards.exportAndDeletion.title);
    expect(html).toContain(t.privacy.cards.analyticsDisabled.title);
    expect(html).toContain("不启用 PostHog");
    expect(html).toContain("30 天冷静期");
    expect(html).toContain('href="/cn/safety"');
    expect(html).toContain('href="/cn/auth/login"');

    assertKeyboardAndLandmarkAccessibility(
      html,
      "cn-privacy-main",
      "/cn/privacy",
    );
  });

  it("does not hardcode unverified hotline phone numbers in CN public pages or messages", () => {
    const unverifiedHotlinePattern =
      /(?:\b(?:110|119|120|12320|12355|96111)\b|\b(?:400|800|010|021|020|0755)[-\s]?\d{3,8}\b|\b\d{7,12}\b)/;

    for (const relPath of PUBLIC_FILES) {
      const source = readWorkspaceFile(relPath);
      expect(source, `unexpected hotline number in ${relPath}`).not.toMatch(
        unverifiedHotlinePattern,
      );
    }
  });

  it("keeps CN public pages strictly isolated from international Firebase, PostHog, auth cookies, and database runtime", () => {
    for (const relPath of [
      "src/app/cn/safety/page.tsx",
      "src/app/cn/privacy/page.tsx",
    ]) {
      const source = readWorkspaceFile(relPath);
      expect(source).not.toMatch(
        /firebase|firestore|posthog|resolveChinaRuntime|next\/headers|\bcookies\b|dangerouslySetInnerHTML|@\/server\//i,
      );
      expect(source).not.toContain("/zh-CN/");
      expect(source).not.toContain("/en/");
    }

    // Verify globals.css provides responsive breakpoints (360/768/1280px) and focus-visible skip-link styles.
    const css = readWorkspaceFile("src/app/globals.css");
    expect(css).toContain(".cn-public-skip-link:focus-visible");
    expect(css).toContain(".cn-public-grid");
    expect(css).toContain("min-height: 44px;");
    expect(css).toContain("@media (max-width: 768px)");
    expect(css).toContain("@media (max-width: 420px)");
  });
});
