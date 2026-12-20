import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const work = mkdtempSync(join(tmpdir(), "seam-package-smoke-"))
const archives = join(work, "archives")
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"))
const artifacts = new Map()

function archive(name) {
  const artifact = artifacts.get(name)
  assert.ok(artifact, `No packed archive for ${name}`)
  return `file:${join(archives, artifact.filename)}`
}

function installedVersion(name, owner) {
  const directory = artifacts.get(owner).directory
  const local = join(root, "packages", directory, "node_modules", name, "package.json")
  return readJson(existsSync(local) ? local : join(root, "node_modules", name, "package.json"))
    .version
}

function checkConsumer(name, packages, peers = [], database = undefined, { tools, prepare } = {}) {
  const cwd = join(work, name)
  const dependencies = Object.fromEntries([
    ...packages.map((name) => [name, archive(name)]),
    ...peers.map((name) => [name, installedVersion(name, packages.at(-1))]),
  ])
  mkdirSync(cwd)
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ private: true, type: "module", dependencies, devDependencies: tools }),
  )
  execFileSync(
    "npm",
    ["install", "--package-lock", "--ignore-scripts", "--no-audit", "--no-fund"],
    {
      cwd,
      stdio: "inherit",
    },
  )

  const lock = readJson(join(cwd, "package-lock.json"))
  for (const pkg of packages) {
    const installed = join(cwd, "node_modules", pkg)
    const source = lock.packages[`node_modules/${pkg}`]
    assert.match(source.resolved, /^file:.*\.tgz$/)
    assert.ok(
      !source.link && !lstatSync(installed).isSymbolicLink(),
      `${pkg} must be installed from its tarball`,
    )
  }

  const installed = Object.keys(lock.packages).filter(Boolean)
  if (peers.length === 0) {
    assert.deepEqual(installed.sort(), packages.map((pkg) => `node_modules/${pkg}`).sort())
  }

  if (name === "core" || name === "sqlite") {
    const example = name === "core" ? "getting-started.mjs" : "sqlite/invoice.mjs"
    const field = name === "core" ? /shipment\.status:/ : /invoice\.status:/
    const script = join(cwd, "quickstart.mjs")
    copyFileSync(join(root, "examples", example), script)
    execFileSync(process.execPath, [script], { cwd, stdio: "inherit" })
    const wrong = spawnSync(process.execPath, [script, "--wrong"], { cwd, encoding: "utf8" })
    assert.equal(wrong.status, 1)
    assert.match(wrong.stderr, /VerificationError:/)
    assert.match(wrong.stderr, field)
  }
  if (name === "sqlite") {
    copyFileSync(join(root, "examples/sqlite/reuse.ts"), join(cwd, "reuse.ts"))
  }
  if (name === "redis" && database) {
    copyFileSync(join(root, "examples/redis-cache.mjs"), join(cwd, "redis-cache.mjs"))
    execFileSync(process.execPath, ["redis-cache.mjs"], {
      cwd,
      stdio: "inherit",
      env: { ...process.env, SEAM_TEST_REDIS_URL: database },
    })
  }
  prepare?.(cwd)
  for (const driver of ["mysql2", "pg"]) {
    if (!peers.includes(driver)) {
      assert.ok(
        !installed.some(
          (path) => path.endsWith(`/node_modules/${driver}`) || path === `node_modules/${driver}`,
        ),
      )
    }
  }

  copyFileSync(join(root, "scripts/package-smoke", `${name}.ts`), join(cwd, "consumer.ts"))
  execFileSync(
    process.execPath,
    [
      join(root, "node_modules/typescript/bin/tsc"),
      "--strict",
      ...(peers.includes("@types/node") ? ["--types", "node"] : []),
      ...(peers.includes("drizzle-orm") ? ["--skipLibCheck"] : []),
      "--target",
      "ES2022",
      "--module",
      "NodeNext",
      "consumer.ts",
      ...(name === "sqlite" ? ["reuse.ts"] : []),
    ],
    { cwd, stdio: "inherit" },
  )
  if (name === "sqlite") execFileSync(process.execPath, ["reuse.js"], { cwd, stdio: "inherit" })
  // Run emitted JavaScript with ordinary Node, without a workspace loader or TS path mappings.
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      "const { main } = await import('./consumer.js'); await main(process.env.SEAM_PACKAGE_TEST_DATABASE_URL, process.env.SEAM_TEST_POSTGRES_URL)",
    ],
    {
      cwd,
      stdio: "inherit",
      env: { ...process.env, SEAM_PACKAGE_TEST_DATABASE_URL: database ?? "" },
    },
  )
  const connected = database || (name === "prisma" && process.env.SEAM_TEST_POSTGRES_URL)
  const databaseResult = connected ? " with a database" : " (imports and types only)"
  const needsService = ["mysql", "postgres", "prisma", "redis", "cli"].includes(name)
  const chromium =
    process.env.SEAM_REQUIRE_INTEGRATION === "1" || process.env.SEAM_TEST_PLAYWRIGHT === "1"
  const browserResult = chromium ? " with Chromium" : " (imports and types only)"
  console.log(
    `Packed ${name} consumer passed${needsService ? databaseResult : name === "playwright" ? browserResult : ""}`,
  )
}

function generatePrismaFixtures(cwd) {
  const prefix = `pack_prisma_${crypto.randomUUID().slice(0, 8)}`
  const generate = (schema) => ["exec", "--offline", "--", "prisma", "generate", "--schema", schema]
  const refused = (name, schema, diagnostic) => {
    writeFileSync(join(cwd, name), schema)
    const result = spawnSync("npm", generate(name), { cwd, encoding: "utf8" })
    assert.equal(result.status, 1)
    assert.match(result.stderr, diagnostic)
  }
  for (const provider of ["mysql", "postgres"]) {
    const name = `prisma-${provider}.prisma`
    const source = readFileSync(join(root, "scripts/package-smoke", name), "utf8").replaceAll(
      "PREFIX",
      prefix,
    )
    writeFileSync(join(cwd, name), source)
    execFileSync("npm", generate(name), { cwd, stdio: "inherit" })
    if (provider === "postgres") {
      refused(
        "prisma-list.prisma",
        source.replace("model Account {", "model Account {\n  tags String[]"),
        /Account\.tags: unsupported list field/,
      )
    }
  }
  refused(
    "prisma-unsupported.prisma",
    'generator seam {\n  provider = "seam-prisma"\n}\ndatasource db {\n  provider = "sqlite"\n}\nmodel Row {\n  id Int @id\n}\n',
    /unsupported datasource provider "sqlite"/,
  )
}

try {
  const mysqlUrl = process.env.SEAM_TEST_MYSQL_URL
  const postgresUrl = process.env.SEAM_TEST_POSTGRES_URL
  const redisUrl = process.env.SEAM_TEST_REDIS_URL
  if (process.env.SEAM_REQUIRE_INTEGRATION === "1" && (!mysqlUrl || !postgresUrl)) {
    throw new Error(
      "Packaged SQL integration requires SEAM_TEST_MYSQL_URL and SEAM_TEST_POSTGRES_URL",
    )
  }
  if (process.env.SEAM_REQUIRE_INTEGRATION === "1" && !redisUrl) {
    throw new Error("Packaged Redis integration requires SEAM_TEST_REDIS_URL")
  }
  execFileSync(process.execPath, [join(root, "scripts/pack-packages.mjs"), archives], {
    stdio: "inherit",
  })
  for (const artifact of readJson(join(archives, "pack-index.json"))) {
    artifacts.set(artifact.name, artifact)
  }
  checkConsumer("core", ["@withseam/core"])
  checkConsumer("sqlite", ["@withseam/core", "@withseam/sql"], ["@types/node"])
  checkConsumer(
    "adapters",
    ["@withseam/core", "@withseam/firebase", "@withseam/gcs", "@withseam/mailpit"],
    ["@types/node"],
  )
  checkConsumer("s3", ["@withseam/core", "@withseam/s3"], ["@types/node"])
  checkConsumer(
    "mysql",
    ["@withseam/core", "@withseam/sql", "@withseam/drizzle"],
    ["mysql2", "drizzle-orm"],
    mysqlUrl,
  )
  checkConsumer("postgres", ["@withseam/core", "@withseam/sql"], ["pg"], postgresUrl)
  const prisma = readJson(join(root, "packages/prisma/package.json"))
  checkConsumer("prisma", ["@withseam/core", "@withseam/sql", "@withseam/prisma"], ["mysql2", "pg"], mysqlUrl, {
    tools: { prisma: prisma.dependencies["@prisma/generator-helper"] },
    prepare: generatePrismaFixtures,
  })
  checkConsumer("redis", ["@withseam/core", "@withseam/redis"], ["@redis/client"], redisUrl)
  checkConsumer("cli", ["@withseam/core", "@withseam/sql", "@withseam/cli"], ["pg", "@types/node"], postgresUrl)
  checkConsumer("playwright", ["@withseam/core", "@withseam/playwright"], ["playwright", "@types/node"])
} finally {
  rmSync(work, { recursive: true, force: true })
}
