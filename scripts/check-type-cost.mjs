// Fails when type checking @withseam/core gets much more expensive (ADR 0007).
// Instantiations are deterministic; memory is a coarse guard.
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const LIMITS = { instantiations: 150_000, memoryKB: 400_000 }

const tsc = fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url))
const output = execFileSync(
  process.execPath,
  [tsc, "--noEmit", "-p", "packages/core/tsconfig.json", "--extendedDiagnostics"],
  { encoding: "utf8" },
)
const read = (label) => Number(new RegExp(`${label}:\\s+(\\d+)`).exec(output)?.[1])
const instantiations = read("Instantiations")
const memoryKB = read("Memory used")
const time = /Check time:\s+([\d.]+s)/.exec(output)?.[1]
console.log(
  `@withseam/core type cost: ${instantiations} instantiations, ${memoryKB}K memory, ${time} check time`,
)
if (!(instantiations <= LIMITS.instantiations) || !(memoryKB <= LIMITS.memoryKB)) {
  console.error(`over the limits ${JSON.stringify(LIMITS)}; see ADR 0007`)
  process.exit(1)
}
