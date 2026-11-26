/* eslint-disable @typescript-eslint/no-require-imports -- Local Node browser harness. */
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const webpack = require("next/dist/compiled/webpack/webpack").webpack;
const root = process.cwd();
fs.mkdirSync(".tmp/analytics", { recursive: true });
for (const name of ["events", "receipt", "posthog", "deletion", "consent"])
  fs.writeFileSync(
    `.tmp/analytics/${name}.js`,
    ts.transpileModule(
      fs.readFileSync(
        `src/features/analytics/${name}.${["consent", "deletion"].includes(name) ? "tsx" : "ts"}`,
        "utf8",
      ),
      {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      },
    ).outputText,
  );
fs.writeFileSync(
  ".tmp/analytics/messages.js",
  'export function useMessages(){return {analytics:{title:"Analytics", notice:"Privacy notice", enabled:"Allowed", disabled:"Off", allow:"Allow", deny:"Reject",exportAction:"Export"}}}',
);
fs.writeFileSync(
  ".tmp/analytics/entry.js",
  'import {startAnalytics} from "./posthog"; window.startAnalytics=startAnalytics; import React from "react"; import {createRoot} from "react-dom/client"; import {AnalyticsConsent} from "./consent"; import {AnalyticsDeletion} from "./deletion"; import {trackAnalytics,stopAnalytics} from "./events"; window.trackAnalytics=trackAnalytics;window.stopAnalytics=stopAnalytics; let root; window.unmountConsent=()=>{root?.unmount();root=undefined;}; window.mountDeletion=(contactEmail)=>{root?.unmount();root=createRoot(document.body.appendChild(document.createElement("div")));root.render(React.createElement(AnalyticsDeletion,{contactEmail,showWithdraw:true}));}; window.mountConsent=(key="en")=>{root??=createRoot(document.body.appendChild(document.createElement("div")));root.render(React.createElement(React.StrictMode,null,React.createElement(AnalyticsConsent,{projectKey:"phc_fictional",key})));};',
);
webpack(
  {
    mode: "development",
    resolve: {
      alias: {
        "@/i18n/use-messages": path.join(root, ".tmp/analytics/messages.js"),
      },
    },
    devtool: false,
    entry: path.join(root, ".tmp/analytics/entry.js"),
    output: {
      path: path.join(root, ".tmp/analytics/bundle"),
      filename: "main.js",
      publicPath: "http://localhost:4189/",
    },
  },
  async (err, stats) => {
    if (err || stats.hasErrors()) throw err || new Error(stats.toString());
    const { chromium } = require("@playwright/test");
    const assert = require("node:assert/strict");
    fs.mkdirSync(path.join(root, ".tmp/analytics/downloads"), {
      recursive: true,
    });
    const browser = await chromium.launch({
      headless: true,
      channel: "chrome",
      downloadsPath: path.join(root, ".tmp/analytics/downloads"),
    });
    const page = await browser.newPage({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    });
    const requests = [];
    let holdSdk = false;
    let releaseSdk;
    let sdkHeld;
    let held;
    function delaySdk() {
      holdSdk = true;
      held = new Promise((resolve) => {
        sdkHeld = resolve;
      });
      return new Promise((resolve) => {
        releaseSdk = resolve;
      });
    }
    let sdkGate;

    page.on("console", (m) => console.log(m.type(), m.text()));
    page.on("pageerror", (e) => console.log(e.message));
    await page.route("**/*", async (route) => {
      const r = route.request();
      if (
        r.url().startsWith("http://localhost:4189/") &&
        new URL(r.url()).pathname.endsWith(".js")
      ) {
        if (holdSdk) {
          sdkHeld();
          await sdkGate;
        }
        const file = path.basename(new URL(r.url()).pathname);
        return route.fulfill({
          status: 200,
          contentType: "application/javascript",
          body: fs.readFileSync(path.join(root, ".tmp/analytics/bundle", file)),
        });
      }
      if (r.url().includes("posthog")) {
        requests.push({ url: r.url(), body: r.postData() });
        await route.fulfill({ status: 200, body: "{}" });
      } else
        await route.fulfill({
          status: 200,
          contentType: "text/html",
          body: "<html><body>fictional-sensitive-email@example.test</body></html>",
        });
    });
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "webdriver", { get: () => false }),
    );
    await page.goto("http://localhost:4189/?secret=fictional-sensitive");
    await page.addScriptTag({ path: ".tmp/analytics/bundle/main.js" });
    await page.evaluate(async () => {
      window.client = await window.startAnalytics("phc_fictional", () => true);
    });
    assert.equal(requests.length, 0);
    await page.evaluate(async () => {
      localStorage.setItem("mindtrace.analytics.v1", "denied");
      window.client = await window.startAnalytics("phc_fictional", () => true);
    });
    assert.equal(requests.length, 0);
    await page.evaluate(async () => {
      localStorage.setItem("mindtrace.analytics.v1", "granted");
      window.client = await window.startAnalytics("phc_fictional", () => true);
      window.client.capture("website_visited");
      window.client.capture("signup_completed");
      window.client.capture("journal_created");
      window.client.capture("$pageview");
    });
    await page.waitForTimeout(700);
    assert.equal(requests.length, 3, JSON.stringify(requests));
    const secret = await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem("mindtrace.analytics.receipt.v1"))
          .secret,
    );
    for (const request of requests) {
      assert(!request.body.includes(secret));
      const payload = JSON.parse(request.body);
      assert.deepEqual(Object.keys(payload.properties).sort(), [
        "$geoip_disable",
        "$process_person_profile",
        "distinct_id",
      ]);
      assert(!JSON.stringify(request).includes("fictional-sensitive"));
    }
    await page.evaluate(() => {
      localStorage.setItem("mindtrace.analytics.v1", "denied");
      window.client.stop();
      window.client.capture("journal_created");
    });
    await page.waitForTimeout(700);
    assert.equal(requests.length, 3);
    assert.equal(
      await page.evaluate(() =>
        localStorage.getItem("mindtrace.analytics.id.v1"),
      ),
      null,
    );
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
      window.mountConsent();
    });
    await page.getByText("Analytics", { exact: true }).click();
    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await page.waitForTimeout(400);
    assert.equal(requests.length, 4);
    const beforeExport = requests.length;
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export", exact: true }).click();
    const download = await downloadPromise;
    const receipt = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
    assert.equal(receipt.kind, "mindtrace-posthog-deletion");
    assert.equal(
      requests.length,
      beforeExport,
      "local export must not send a request",
    );
    await page.evaluate(() => window.mountConsent("zh-CN"));
    await page.waitForTimeout(400);
    assert.equal(
      requests.length,
      4,
      "StrictMode and language remount must not duplicate visits",
    );
    await page.reload();
    await page.addScriptTag({ path: ".tmp/analytics/bundle/main.js" });
    await page.evaluate(() => window.mountConsent());
    await page.waitForTimeout(400);
    assert.equal(requests.length, 4, "refresh must not duplicate visits");
    await page.getByText("Analytics", { exact: true }).click();
    await page.evaluate(() => {
      window.trackAnalytics("signup_completed");
      window.trackAnalytics("journal_created");
    });
    await page.waitForTimeout(400);
    assert.equal(requests.length, 6);
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    await page.evaluate(() => window.trackAnalytics("journal_created"));
    await page.waitForTimeout(400);
    assert.equal(requests.length, 6);
    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await page.waitForTimeout(300);
    assert.equal(
      requests.length,
      7,
      "reconsent records only a new visit, never prior business events",
    );
    assert.notEqual(
      JSON.parse(requests[6].body).properties.distinct_id,
      JSON.parse(requests[5].body).properties.distinct_id,
      "new authorization must get a new identity",
    );
    await page.evaluate(() => window.stopAnalytics());
    await page.evaluate(() => window.trackAnalytics("signup_completed"));
    await page.waitForTimeout(300);
    assert.equal(requests.length, 7, "logout must stop capture");
    assert.equal(
      await page.evaluate(() =>
        localStorage.getItem("mindtrace.analytics.id.v1"),
      ),
      null,
    );
    // Fresh module graph: hold the actual SDK chunk, not a timer approximation.
    const beforeRace = requests.length;
    await page.reload();
    await page.addScriptTag({ path: ".tmp/analytics/bundle/main.js" });
    await page.evaluate(() => window.mountConsent());
    await page.getByText("Analytics", { exact: true }).click();
    sdkGate = delaySdk();
    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await held;
    await page.evaluate(() => window.stopAnalytics());
    holdSdk = false;
    releaseSdk();
    await page.waitForTimeout(400);
    assert.equal(
      requests.length,
      beforeRace,
      "delayed SDK + immediate logout must send nothing",
    );
    assert.equal(
      await page.evaluate(() => localStorage.getItem("mindtrace.analytics.v1")),
      "denied",
    );
    await page.reload();
    await page.addScriptTag({ path: ".tmp/analytics/bundle/main.js" });
    await page.evaluate(() => window.mountConsent());
    await page.getByText("Analytics", { exact: true }).click();
    sdkGate = delaySdk();
    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await held;
    await page.evaluate(() => {
      window.stopAnalytics();
      document.querySelectorAll("button")[0].click();
      document.querySelectorAll("button")[1].click();
      window.unmountConsent();
    });
    holdSdk = false;
    releaseSdk();
    await page.waitForTimeout(400);
    assert.equal(
      requests.length,
      beforeRace,
      "StrictMode + fast allow/revoke + unmount must invalidate pending work",
    );
    await page.evaluate(() => {
      window.mountConsent();
      window.realDigest = crypto.subtle.digest.bind(crypto.subtle);
      crypto.subtle.digest = (...args) => {
        window.digestEntered = true;
        return new Promise((resolve) => {
          window.releaseDigest = () => resolve(window.realDigest(...args));
        });
      };
    });
    await page.getByText("Analytics", { exact: true }).click();
    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await page.waitForFunction(() => window.digestEntered === true);
    await page.evaluate(() => {
      window.stopAnalytics();
      window.releaseDigest();
      crypto.subtle.digest = window.realDigest;
    });
    await page.waitForTimeout(300);
    assert.equal(
      await page.evaluate(() =>
        localStorage.getItem("mindtrace.analytics.receipt.v1"),
      ),
      null,
    );
    assert.equal(
      await page.evaluate(() =>
        localStorage.getItem("mindtrace.analytics.id.v1"),
      ),
      null,
    );
    assert.equal(
      requests.length,
      beforeRace,
      "revocation during Web Crypto must not save or send stale identity",
    );
    await page.evaluate(() => window.mountDeletion("privacy@example.test"));
    const mailbox = page.locator('a[href^="mailto:"]');
    assert.equal(
      await mailbox.getAttribute("href"),
      "mailto:privacy@example.test",
    );
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    assert.equal(
      requests.length,
      beforeRace,
      "intake and withdrawal do not auto-upload secrets",
    );
    await page.evaluate(() => window.mountDeletion());
    assert.equal(await page.locator('a[href^="mailto:"]').count(), 0);
    await browser.close();
    console.log(
      "PASS actual SDK browser transport: default/refused/revoked zero requests; exactly three allowlisted events; no sensitive bait or SDK default properties",
    );
  },
);
