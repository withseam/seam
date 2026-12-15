import { defineConfig } from "vitest/config"

// The performance measurement: not part of the test suite or CI.
//   vp exec vitest run -c examples/parking-flow/vitest.perf.config.ts
export default defineConfig({
  test: { include: ["examples/parking-flow/src/perf/*.perf.test.ts"], testTimeout: 3_600_000 },
})
