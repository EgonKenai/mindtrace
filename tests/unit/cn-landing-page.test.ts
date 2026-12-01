import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import ChinaLandingPage, { metadata } from "@/app/cn/page";
import { cnLanding as t } from "@/i18n/messages/cn-landing";

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

describe("China Mainland /cn landing page (offline)", () => {
  it("renders top nav, hero value proposition, 5 core feature cards, and non-medical disclaimer", () => {
    const html = renderToStaticMarkup(React.createElement(ChinaLandingPage));

    expect(metadata.title).toBe(t.metaTitle);
    expect(html).toContain('lang="zh-CN"');
    expect(html).toContain("auth-shell");
    expect(html).toContain("<strong>MindTrace</strong>");

    // Top navigation links
    expect(html).toContain('href="/cn/auth/login"');
    expect(html).toContain('href="/cn/auth/register"');
    expect(html).toContain('href="/cn/safety"');
    expect(html).toContain('href="/cn/privacy"');

    // Hero value proposition & primary/secondary CTAs
    expect(html).toContain(t.hero.title);
    expect(html).toContain(t.hero.primaryCta);
    expect(html).toContain(t.hero.secondaryCta);

    // 5 core feature titles in order
    const featureTitles = [
      "每日轻记录",
      "情绪、压力与精力趋势图",
      "日历绿点回顾",
      "长期洞察与小计划",
      "安全边界与数据自主",
    ];
    let lastPos = -1;
    for (const title of featureTitles) {
      const pos = html.indexOf(title);
      expect(pos, `expected feature title ${title}`).toBeGreaterThan(lastPos);
      lastPos = pos;
    }

    // Browser-frame previews (SVG fallback when PNG screenshots are not yet added)
    expect(html).toContain("cn-landing-browser-frame");
    expect(html).toContain("<svg");

    // Non-medical footer disclaimer
    expect(html).toContain(t.footer.disclaimerTitle);
    expect(html).toContain(t.footer.disclaimerBody);

    // Restrained natural copy without regional or non-AI labels
    expect(html).not.toContain("中国大陆版");
    expect(html).not.toContain("国际版");
    expect(html).not.toContain("非 AI");
  });

  it("stays strictly isolated from Firebase, PostHog, international routes, and DB runtime", () => {
    const pageSource = readWorkspaceFile("src/app/cn/page.tsx");
    expect(pageSource).not.toMatch(
      /firebase|firestore|posthog|resolveChinaRuntime|@\/server\//i,
    );
    expect(pageSource).not.toContain("/zh-CN/");
    expect(pageSource).not.toContain("/en/");

    // Preview build script syncs public/ into .next/standalone/public for screenshots.
    const previewScript = readWorkspaceFile(
      "scripts/start-local-friend-preview.ps1",
    );
    expect(previewScript).toContain("Join-Path $standaloneDir 'public'");
    expect(previewScript).toContain("Copy-Item -LiteralPath $sourcePublicDir");
  });
});
