import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    // Integration suites share one database per engine.
    fileParallelism: false,
    include: ["packages/*/src/**/__tests__/**/*.test.ts", "examples/*/src/**/__tests__/**/*.test.ts"],
  },
})
