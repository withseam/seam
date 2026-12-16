import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  copyFileSync,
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

function archive(name) {
  const { version } = readJson(join(root, "packages", name.slice("seam-".length), "package.json"))
  return `file:${join(archives, `${name}-${version}.tgz`)}`
}

function installedVersion(name) {
  const workspace = name === "@redis/client" ? join(root, "packages", "redis") : root
  return readJson(join(workspace, "node_modules", name, "package.json")).version
}

function checkConsumer(name, packages, peers = [], database = undefined) {
  const cwd = join(work, name)
  const dependencies = Object.fromEntries([
    ...packages.map((name) => [name, archive(name)]),
    ...peers.map((name) => [name, installedVersion(name)]),
  ])
  mkdirSync(cwd)
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ private: true, type: "module", dependencies }),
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

  if (name === "core") {
    copyFileSync(join(root, "examples/getting-started.mjs"), join(cwd, "getting-started.mjs"))
    execFileSync(process.execPath, ["getting-started.mjs"], { cwd, stdio: "inherit" })
  }
  if (name === "redis" && database) {
    copyFileSync(join(root, "examples/redis-cache.mjs"), join(cwd, "redis-cache.mjs"))
    execFileSync(process.execPath, ["redis-cache.mjs"], {
      cwd,
      stdio: "inherit",
      env: { ...process.env, SEAM_TEST_REDIS_URL: database },
    })
  }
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
      ...(peers.includes("drizzle-orm") ? ["--skipLibCheck"] : []),
      "--target",
      "ES2022",
      "--module",
      "NodeNext",
      "consumer.ts",
    ],
    { cwd, stdio: "inherit" },
  )
  // Run emitted JavaScript with ordinary Node, without a workspace loader or TS path mappings.
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      "const { main } = await import('./consumer.js'); await main(process.env.SEAM_PACKAGE_TEST_DATABASE_URL)",
    ],
    {
      cwd,
      stdio: "inherit",
      env: { ...process.env, SEAM_PACKAGE_TEST_DATABASE_URL: database ?? "" },
    },
  )
  const databaseResult = database ? " with a database" : " (imports and types only)"
  const needsService = name === "mysql" || name === "postgres" || name === "redis"
  console.log(`Packed ${name} consumer passed${needsService ? databaseResult : ""}`)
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
  checkConsumer("core", ["seam-core"])
  checkConsumer("adapters", ["seam-core", "seam-firebase", "seam-gcs", "seam-mailpit"])
  checkConsumer(
    "mysql",
    ["seam-core", "seam-sql", "seam-drizzle"],
    ["mysql2", "drizzle-orm"],
    mysqlUrl,
  )
  checkConsumer("postgres", ["seam-core", "seam-sql"], ["pg"], postgresUrl)
  checkConsumer("redis", ["seam-core", "seam-redis"], ["@redis/client"], redisUrl)
} finally {
  rmSync(work, { recursive: true, force: true })
}
