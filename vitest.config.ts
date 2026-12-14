import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    // Integration suites share one database per engine.
    fileParallelism: false,
    include: ["src/**/__tests__/**/*.test.ts", "packages/*/src/**/__tests__/**/*.test.ts"],
  },
})
