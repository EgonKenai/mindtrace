import { defineConfig } from "@playwright/test";
const origin = process.env.MINDTRACE_CN_BROWSER_ORIGIN;
if (
  process.env.MINDTRACE_CN_BROWSER_AUTHORIZATION !== "LOCAL_MOCK_ONLY" ||
  !origin
)
  throw new Error("CLOSED_HTTPS_HARNESS_REQUIRED");
const url = new URL(origin);
if (
  url.protocol !== "https:" ||
  !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
  url.origin !== origin
)
  throw new Error("LOOPBACK_HTTPS_ONLY");
export default defineConfig({
  testDir: "tests/e2e-china-auth",
  retries: 0,
  workers: 1,
  use: {
    baseURL: origin,
    ignoreHTTPSErrors: true,
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  reporter: "line",
});
