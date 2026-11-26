import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const requiredKeys = [
  "NEXT_PUBLIC_FIREBASE_API_KEY",
  "NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN",
  "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
  "NEXT_PUBLIC_FIREBASE_APP_ID",
];

try {
  const config = JSON.parse(
    readFileSync("cloudbase/firebase-public.json", "utf8"),
  );
  if (
    !config ||
    typeof config !== "object" ||
    Array.isArray(config) ||
    Object.keys(config).some((key) => !requiredKeys.includes(key))
  ) {
    throw new Error();
  }
  for (const key of requiredKeys) {
    if (
      typeof config[key] !== "string" ||
      !config[key].trim() ||
      /demo-api-key|demo-app-id|localhost|mindtrace-demo|[\r\n]/u.test(
        config[key],
      )
    ) {
      console.error(`CloudBase build requires a valid public setting: ${key}`);
      process.exit(1);
    }
  }
  const result = spawnSync("pnpm", ["build"], {
    env: {
      ...process.env,
      ...config,
      NEXT_PUBLIC_USE_FIREBASE_EMULATORS: "false",
    },
    stdio: "inherit",
  });
  process.exit(result.status ?? 1);
} catch {
  console.error(
    "CloudBase build requires cloudbase/firebase-public.json with only the four Firebase Web app public settings. Never include server credentials.",
  );
  process.exit(1);
}
