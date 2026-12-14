import { describe, test } from "vitest"
import { conformanceSuite, memoryHarness } from "../testkit/index.js"

conformanceSuite("memory store", memoryHarness(), { describe, test }, { cases: 200 })
