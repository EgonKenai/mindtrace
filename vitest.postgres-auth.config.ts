import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/postgres/auth-behavior.integration.test.ts"],
    fileParallelism: false,
    retry: 0,
    testTimeout: 120000,
    reporters: ["default"],
  },
});
