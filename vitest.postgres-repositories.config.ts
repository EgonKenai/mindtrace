import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(
        new URL("./tests/fixtures/server-only.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    include: ["tests/postgres/repositories.integration.test.ts"],
    fileParallelism: false,
    retry: 0,
    testTimeout: 60000,
    hookTimeout: 15000,
    // Explicit reporter: agent mode otherwise suppresses successful phase markers.
    reporters: ["default"],
  },
});
