import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import ts from "typescript";
import { chromium } from "@playwright/test";

const root = process.cwd();
const dir = path.join(root, ".tmp/analytics-runtime-next");
fs.mkdirSync(path.join(dir, "app"), { recursive: true });
fs.writeFileSync(
  path.join(dir, "package.json"),
  JSON.stringify({ private: true, type: "module" }),
);
fs.writeFileSync(
  path.join(dir, "next.config.mjs"),
  "export default {experimental:{cpus:1}};",
);
for (const name of [
  "server-config",
  "events",
  "receipt",
  "posthog",
  "deletion",
  "consent",
]) {
  const source = fs.readFileSync(
    path.join(
      root,
      `src/features/analytics/${name}.${["consent", "deletion"].includes(name) ? "tsx" : "ts"}`,
    ),
    "utf8",
  );
  const output = ts
    .transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    })
    .outputText.replaceAll("@/i18n/use-messages", "./messages");
  fs.writeFileSync(path.join(dir, "app", name + ".js"), output);
}
fs.writeFileSync(
  path.join(dir, "app/messages.js"),
  'export function useMessages(){return {analytics:{title:"Analytics",notice:"Privacy",enabled:"Allowed",disabled:"Off",allow:"Allow",deny:"Reject"}}}',
);
fs.writeFileSync(
  path.join(dir, "app/layout.js"),
  'import React from "react"; export default function Layout({children}){return React.createElement("html",null,React.createElement("body",null,children));}',
);
fs.writeFileSync(
  path.join(dir, "app/page.js"),
  'import React from "react"; import {headers} from "next/headers"; import {analyticsConfig} from "./server-config"; import {AnalyticsConsent} from "./consent"; export default async function Page(){await headers();const config=analyticsConfig(); return React.createElement("main",{id:"gate","data-enabled":String(Boolean(config))},config?React.createElement(AnalyticsConsent,{projectKey:config.key}):null);}',
);
const env = { NEXT_TELEMETRY_DISABLED: "1" };
for (const key of [
  "PATH",
  "SystemRoot",
  "WINDIR",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
])
  if (process.env[key]) env[key] = process.env[key];
const next = path.join(root, "node_modules/next/dist/bin/next");
if (!process.argv.includes("--reuse")) {
  const build = spawn(process.execPath, [next, "build", ".", "--webpack"], {
    cwd: dir,
    env,
    stdio: "inherit",
  });
  assert.equal((await once(build, "exit"))[0], 0, "isolated Next build failed");
}
const buildId = fs.readFileSync(path.join(dir, ".next/BUILD_ID"), "utf8");
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const [label, patch, enabled] of [
    ["enabled", {}, true],
    ["false", { POSTHOG_ENABLED: "false" }, false],
    ["missing-switch", { POSTHOG_ENABLED: "" }, false],
    ["cn", { APP_MARKET: "cn" }, false],
    ["cloudbase", { AUTH_PROVIDER: "cloudbase" }, false],
    ["postgres", { DATA_BACKEND: "postgres" }, false],
    ["missing-key", { POSTHOG_PROJECT_KEY: "" }, false],
    ["missing-email", { ANALYTICS_DELETION_PRIVACY_EMAIL: "" }, false],
  ]) {
    // An occupied port is an error, never terminate an unknown listener.
    const net = await import("node:net");
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(43187, "127.0.0.1", resolve);
    });
    await new Promise((resolve) => probe.close(resolve));
    const child = spawn(
      process.execPath,
      [next, "start", ".", "--hostname", "127.0.0.1", "--port", "43187"],
      {
        cwd: dir,
        env: {
          ...env,
          POSTHOG_ENABLED: "true",
          APP_MARKET: "global",
          AUTH_PROVIDER: "firebase",
          DATA_BACKEND: "firestore",
          POSTHOG_PROJECT_KEY: "phc_fictional",
          ANALYTICS_DELETION_PRIVACY_EMAIL: "privacy@example.test",
          ...patch,
        },
        stdio: "inherit",
      },
    );
    const context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    });
    try {
      let ready = false;
      for (let i = 0; i < 100; i++) {
        try {
          const response = await fetch("http://127.0.0.1:43187");
          if (response.ok) {
            ready = true;
            break;
          }
        } catch (error) {
          if (error.cause?.code === "EACCES")
            throw new Error(
              "Local loopback denied: rerun with local network permission",
            );
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      assert(ready, "local fixture failed to start");
      const requests = [];
      await context.route("**/*", async (route) => {
        const url = route.request().url();
        if (url.startsWith("http://127.0.0.1:43187/")) return route.continue();
        requests.push(url);
        return route.fulfill({ status: 200, body: "{}" });
      });
      await context.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", { get: () => false });
        localStorage.setItem("mindtrace.analytics.v1", "granted");
      });
      const page = await context.newPage();
      await page.goto("http://127.0.0.1:43187");
      assert.equal(
        await page.locator("#gate").getAttribute("data-enabled"),
        String(enabled),
      );
      if (enabled)
        await page.waitForFunction(
          () => sessionStorage.getItem("mindtrace.analytics.visit.v1") === "1",
        );
      await page.waitForTimeout(300);
      assert.equal(requests.length, enabled ? 1 : 0, label);
      assert.equal(
        fs.readFileSync(path.join(dir, ".next/BUILD_ID"), "utf8"),
        buildId,
      );
      console.log(
        `PASS same Next BUILD_ID runtime ${label}: requests=${requests.length}`,
      );
    } finally {
      await context.close();
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
} finally {
  await browser.close();
}
