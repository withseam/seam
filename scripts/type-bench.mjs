#!/usr/bin/env node
// Type-checking cost of manifests at scale (ADR 0007, ADR 0018). Generates a
// Drizzle schema and manifests into packages/drizzle/.type-bench/ and runs
// tsc --extendedDiagnostics on them alone.
//
//   node scripts/type-bench.mjs --tables 200 --entries 1000 --layers 20 --api typed
//
// --api typed: handles (defineStore, expr.ref(handle, field)).
// --api strings: the string builder of earlier versions, for comparison on a
//   checkout that still has it. Both describe the same entries and references.

import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

const { values } = parseArgs({
  options: {
    tables: { type: "string", default: "200" },
    entries: { type: "string", default: "200" },
    layers: { type: "string", default: "1" },
    dynamic: { type: "string", default: "0" },
    api: { type: "string", default: "typed" },
    "schema-only": { type: "boolean", default: false },
    check: { type: "boolean", default: false },
  },
})
const T = Number(values.tables)
const E = Number(values.entries)
const L = Number(values.layers)
const D = Number(values.dynamic)
const typed = values.api === "typed"

const root = fileURLToPath(new URL("..", import.meta.url))
const dir = join(root, "packages/drizzle/.type-bench")
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })

// 15 columns per table, of the kinds an application uses.
let schema = `import * as pg from "drizzle-orm/pg-core"\nexport const status = pg.pgEnum("status", ["open", "closed"])\n`
for (let t = 0; t < T; t++) {
  schema += `export const t${t} = pg.pgTable("t${t}", {
  id: pg.serial("id").primaryKey(),
  refId: pg.integer("ref_id").notNull(),
  s1: pg.text("s1").notNull(), s2: pg.text("s2"), s3: pg.varchar("s3", { length: 40 }).notNull(), s4: pg.text("s4"),
  n1: pg.integer("n1").notNull(), n2: pg.integer("n2"), n3: pg.bigint("n3", { mode: "number" }),
  b1: pg.boolean("b1").notNull().default(false),
  d1: pg.numeric("d1"),
  at: pg.timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  doc: pg.jsonb("doc"),
  state: status("state").notNull(),
  day: pg.date("day"),
})\n`
}
writeFileSync(join(dir, "schema.ts"), schema)

const table = (i) => `t${i % T}`
const fields = (i, ref) =>
  `{ id: expr.generated(), ref_id: ${ref}, s1: "x${i}", s3: "y", n1: ${i}, state: "open" }`
const refTo = (key) => (typed ? `expr.ref(${key}, "id")` : `expr.ref("${key}", "id")`)

let manifest = typed
  ? `import { defineManifest, defineStore, expr, resourceType } from "@withseam/core"
import { defineDrizzleStore } from "@withseam/drizzle"
import * as schema from "./schema.js"
const db = defineDrizzleStore("db", schema).resources
const mail = defineStore("mail", { messages: resourceType<{ id: string; to: string; subject: string }, "id">() })
`
  : `import { defineManifest, expr } from "@withseam/core"
import * as schema from "./schema.js"
void schema
`
if (!values["schema-only"]) {
  // Root: E entries, each referencing the previous one; one mail per 10 rows,
  // referencing a row in another store. Every handle is published.
  manifest += `export const m0 = defineManifest("m0", (m) => {\n`
  for (let i = 0; i < E; i++) {
    const ref = i === 0 ? "0" : refTo(`e${i - 1}`)
    manifest += typed
      ? `  const e${i} = m.entry("e${i}", db.${table(i)}, ${fields(i, ref)})\n`
      : `  m.entry("e${i}", "db", "${table(i)}", ${fields(i, ref)})\n`
    if (i % 10 === 0)
      manifest += typed
        ? `  m.entry("mail${i}", mail.messages, { id: expr.generated(), to: expr.ref(e${i}, "s1"), subject: "hi" })\n`
        : `  m.entry("mail${i}", "mail", "messages", { id: expr.generated(), to: expr.ref("e${i}", "s1"), subject: "hi" })\n`
  }
  manifest += typed
    ? `  return { ${Array.from({ length: E }, (_, i) => `e${i}`).join(", ")} }\n})\n`
    : `})\n`
  // Layers: each updates two inherited entries and adds five that reference them.
  for (let l = 1; l < L; l++) {
    const parent = `m${l - 1}`
    const h = (key) => (typed ? `m0.handles.${key}` : `"${key}"`)
    manifest += `export const m${l} = ${parent}.extend("m${l}", (m) => {\n`
    manifest += `  m.update(${h(`e${l % E}`)}, { s1: "u${l}" })\n  m.update(${h(`e${(l * 7) % E}`)}, { n1: ${l} })\n`
    for (let k = 0; k < 5; k++) {
      const ref = typed
        ? `expr.ref(m0.handles.e${(l + k) % E}, "id")`
        : `expr.ref("e${(l + k) % E}", "id")`
      manifest += typed
        ? `  m.entry("l${l}_${k}", db.${table(l + k)}, ${fields(k, ref)})\n`
        : `  m.entry("l${l}_${k}", "db", "${table(l + k)}", ${fields(k, ref)})\n`
    }
    manifest += `})\n`
  }
  // Dynamic entries built in a loop.
  if (D > 0) {
    manifest += `export const dynamic = defineManifest("dynamic", (m) => {\n`
    manifest += typed
      ? `  let previous = m.entry("d0", db.t0, ${fields(0, "0")})\n  for (let i = 1; i < ${D}; i++) previous = m.entry(\`d\${i}\`, db.t${1 % T}, { id: expr.generated(), ref_id: expr.ref(previous, "id"), s1: "d", s3: "y", n1: i, state: "open" })\n`
      : `  m.entry("d0", "db", "t0", ${fields(0, "0")})\n  for (let i = 1; i < ${D}; i++) m.entry(\`d\${i}\`, "db", "t${1 % T}", { id: expr.generated(), ref_id: expr.ref(\`d\${i - 1}\`, "id"), s1: "d", s3: "y", n1: i, state: "open" })\n`
    manifest += `})\n`
  }
}
writeFileSync(join(dir, "manifest.ts"), manifest)
writeFileSync(
  join(dir, "tsconfig.json"),
  JSON.stringify({
    extends: "../../../tsconfig.json",
    compilerOptions: { noEmit: true },
    include: ["*.ts"],
  }),
)

const tsc = join(root, "node_modules/typescript/bin/tsc")
let output
try {
  output = execFileSync(
    process.execPath,
    [tsc, "-p", join(dir, "tsconfig.json"), "--extendedDiagnostics"],
    {
      encoding: "utf8",
    },
  )
} catch (error) {
  console.error(error.stdout || error.message)
  process.exit(1)
}
const read = (label) => Number(new RegExp(`${label}:\\s+(\\d+)`).exec(output)?.[1])
const time = (label) => new RegExp(`${label}:\\s+([\\d.]+)s`).exec(output)?.[1]
const metrics = {
  api: values.api,
  tables: T,
  entries: values["schema-only"] ? 0 : E,
  layers: L,
  dynamic: D,
  instantiations: read("Instantiations"),
  memoryKB: read("Memory used"),
  checkSeconds: Number(time("Check time")),
  totalSeconds: Number(time("Total time")),
}
console.log(JSON.stringify(metrics))
if (values.check) {
  const limits = { instantiations: 2_400_000, memoryKB: 360_000 }
  if (!(metrics.instantiations <= limits.instantiations && metrics.memoryKB <= limits.memoryKB)) {
    console.error(`over the typed-manifest limits ${JSON.stringify(limits)}; see ADR 0018`)
    process.exitCode = 1
  }
}
