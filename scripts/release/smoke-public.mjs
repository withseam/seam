import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { unpack, verifyArchives, verifyGitHub } from "./archives.mjs"
import { selectReceipt } from "./receipt.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"))

// A later release is checked against its approved Actions artifact.
function approvedHashes() {
  const receipt = {
    source: process.env.RELEASE_SOURCE,
    version: process.env.RELEASE_VERSION,
    artifact: process.env.RELEASE_ARTIFACT,
    digest: process.env.RELEASE_DIGEST,
  }
  verifyGitHub(receipt)
  const dir = mkdtempSync(join(tmpdir(), "seam-approved-"))
  try {
    unpack(receipt, dir)
    const candidates = verifyArchives(receipt, dir)
    return {
      version: receipt.version,
      hashes: Object.fromEntries(candidates.map(({ path, hash }) => [basename(path), hash])),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const first = readJson(join(root, "scripts/release/first-beta.json"))
const { version, hashes } =
  selectReceipt("public", process.env, first) === first ? first : approvedHashes()
const packages = Object.keys(hashes).map((file) => {
  assert.ok(file.startsWith("withseam-") && file.endsWith(`-${version}.tgz`))
  return `@withseam/${file.slice("withseam-".length, -`-${version}.tgz`.length)}`
})

const connectionString = process.env.SEAM_RELEASE_TEST_POSTGRES_URL
assert.ok(
  connectionString,
  "Set SEAM_RELEASE_TEST_POSTGRES_URL to a disposable PostgreSQL database",
)
const database = URL.parse(connectionString)
assert.ok(
  database?.hostname &&
    ["postgres:", "postgresql:"].includes(database.protocol) &&
    /(?:^|[^a-z0-9])tests?(?:[^a-z0-9]|$)/i.test(decodeURIComponent(database.pathname.slice(1))),
  "Use an explicit PostgreSQL host and test database name, such as seam_release_test",
)
assert.ok(
  !["host", "hostaddr", "port", "dbname", "database", "options"].some((key) =>
    database.searchParams.has(key),
  ),
  "Put the database and endpoint in the PostgreSQL URL authority and path",
)

const publicRegistry = "https://registry.npmjs.org/"
const registry = new URL(process.env.SEAM_RELEASE_SCOPE_REGISTRY || publicRegistry)
assert.ok(
  registry.href === publicRegistry ||
    (registry.protocol === "http:" &&
      registry.hostname === "127.0.0.1" &&
      registry.pathname === "/" &&
      !registry.username &&
      !registry.password &&
      !registry.search &&
      !registry.hash),
  "Use the public npm registry or a read-only loopback registry for rehearsal",
)

const cwd = mkdtempSync(join(tmpdir(), "seam-public-smoke-"))
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^npm_config_|^seam_release_test_postgres_url$/i.test(key),
  ),
)
const run = (command, args, runEnv = env) =>
  execFileSync(command, args, { cwd, env: runEnv, stdio: "inherit", timeout: 180_000 })
const local = (file) => join(cwd, file)

try {
  const userconfig = local("user.npmrc")
  const globalconfig = local("global.npmrc")
  writeFileSync(userconfig, `@withseam:registry=${registry.href}\n`)
  writeFileSync(globalconfig, "")
  writeFileSync(local("package.json"), '{"private":true,"type":"module"}\n')
  const npmOptions = [
    "--registry",
    publicRegistry,
    "--userconfig",
    userconfig,
    "--globalconfig",
    globalconfig,
    "--cache",
    local("npm-cache"),
    "--ignore-scripts",
  ]
  const exactPackages = packages.map((name) => `${name}@${version}`)
  run("npm", [
    "install",
    "--save-exact",
    "--no-audit",
    "--no-fund",
    ...npmOptions,
    ...exactPackages,
    "drizzle-orm@0.45.2",
    "pg@8.23.1",
    "prisma@7.10.1",
    "typescript@7.0.2",
    "@types/node@25",
    "@types/pg@8",
  ])

  const lock = readJson(local("package-lock.json"))
  const scopedPaths = Object.keys(lock.packages).filter((path) =>
    path.includes("node_modules/@withseam/"),
  )
  assert.deepEqual(scopedPaths.sort(), packages.map((name) => `node_modules/${name}`).sort())
  for (const name of packages) {
    const entry = lock.packages[`node_modules/${name}`]
    assert.equal(entry.version, version)
    assert.equal(new URL(entry.resolved).origin, registry.origin)
  }
  // Fetch the archives through npm and verify that the bytes match the lock and approval.
  run("npm", ["pack", "--prefer-offline", "--quiet", ...npmOptions, ...exactPackages])
  for (const [archive, expected] of Object.entries(hashes)) {
    const bytes = readFileSync(local(archive))
    const name = `@withseam/${archive.slice("withseam-".length, -`-${version}.tgz`.length)}`
    const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`
    assert.equal(integrity, lock.packages[`node_modules/${name}`].integrity, archive)
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expected, archive)
  }
  console.log(
    `Installed all ${packages.length} approved Seam ${version} archives from ${registry.origin}`,
  )

  for (const [source, field] of [
    ["getting-started.mjs", /shipment\.status:/],
    ["sqlite/invoice.mjs", /invoice\.status:/],
  ]) {
    copyFileSync(join(root, "examples", source), local("quickstart.mjs"))
    run(process.execPath, ["quickstart.mjs"])
    const wrong = spawnSync(process.execPath, ["quickstart.mjs", "--wrong"], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 30_000,
    })
    assert.equal(wrong.status, 1)
    assert.match(wrong.stderr, /VerificationError:/)
    assert.match(wrong.stderr, field)
  }

  const prefix = `seam_release_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`
  writeFileSync(
    local("schema.prisma"),
    `
generator seam {
  provider = "seam-prisma"
  output = "./generated"
}

datasource db {
  provider = "postgresql"
}

model Invoice {
  id Int @id @default(autoincrement()) @map("invoice_id")
  status String
  @@map("${prefix}_prisma")
}
`,
  )
  run("npm", ["exec", "--offline", "--", "prisma", "generate", "--schema", "schema.prisma"])

  writeFileSync(
    local("consumer.ts"),
    `
import assert from "node:assert/strict"
import { createSeam, defineManifest, defineStore, expr, VerificationError, type Resource, type StoreAdapter } from "@withseam/core"
import { defineDrizzleStore } from "@withseam/drizzle"
import { sqlStore, type Dialect } from "@withseam/sql"
import { postgresDialect } from "@withseam/sql/postgres"
import { pgTable, serial, text } from "drizzle-orm/pg-core"
import { prismaSchema, prismaTables } from "./generated/schema.js"

const connectionString = process.env.SEAM_RELEASE_TEST_POSTGRES_URL!
const drizzleTable = "${prefix}_drizzle"
const prismaTable = "${prefix}_prisma"
const drizzle = defineDrizzleStore("db", {
  invoices: pgTable(drizzleTable, {
    invoiceId: serial("invoice_id").primaryKey(),
    status: text().notNull(),
  }),
})
const prisma = defineStore("db", prismaSchema)

async function exercise(
  label: string,
  table: string,
  resource: Resource<{ readonly invoice_id: number; readonly status: string }, "invoice_id">,
  bind: (dialect: Dialect) => Readonly<Record<string, StoreAdapter>>,
) {
  const dialect = postgresDialect({ connectionString })
  let created = false
  try {
    const seam = createSeam({ stores: bind(dialect) })
    // Let Seam verify the server-reported database name before any DDL.
    await seam.assert(defineManifest("test-target", () => {}))
    await dialect.query(\`CREATE TABLE "\${table}" (invoice_id SERIAL PRIMARY KEY, status TEXT NOT NULL)\`, [])
    created = true

    const draft = defineManifest("draft", (m) => ({
      invoice: m.entry("invoice", resource, {
        invoice_id: expr.generated(),
        status: "draft",
      }),
    }))
    const paid = draft.extend("paid", (m) => m.update(draft.handles.invoice, { status: "paid" }))
    const before = await seam.setup(draft)
    const id = before.get(draft.handles.invoice, "invoice_id")
    assert.equal(id.status, "observed")
    await assert.rejects(seam.assert(paid, { before }), VerificationError)
    await dialect.query(\`UPDATE "\${table}" SET status = $1 WHERE invoice_id = $2\`, ["paid", id.value])
    await seam.assert(paid, { before })
    console.log(\`PostgreSQL + \${label} verified.\`)
  } finally {
    try {
      if (created) await dialect.query(\`DROP TABLE "\${table}"\`, [])
    } finally {
      await dialect.close()
    }
  }
}

await exercise("Drizzle", drizzleTable, drizzle.resources.invoices, (dialect) => drizzle.bind(dialect))
await exercise("Prisma", prismaTable, prisma.Invoice, (dialect) => ({
  db: sqlStore({ dialect, tables: prismaTables }),
}))
`,
  )
  run(process.execPath, [
    "node_modules/typescript/bin/tsc",
    "--strict",
    "--skipLibCheck",
    "--types",
    "node",
    "--module",
    "NodeNext",
    "--target",
    "ES2022",
    "consumer.ts",
  ])
  run(process.execPath, ["consumer.js"], {
    ...env,
    SEAM_RELEASE_TEST_POSTGRES_URL: connectionString,
  })
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
