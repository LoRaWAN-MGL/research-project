import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // DB integration tests share one Postgres server; each file uses its own throwaway schema.
    testTimeout: 20_000,
  },
});
