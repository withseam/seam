import { defineConfig } from "vitest/config"

// The core suite only, for mutation testing (stryker.config.json).
export default defineConfig({
  test: { include: ["packages/core/src/**/__tests__/**/*.test.ts"] },
})
