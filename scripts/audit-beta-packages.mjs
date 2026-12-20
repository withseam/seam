import assert from "node:assert/strict"
import { execFile as execFileCallback, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { distTag, packages as releasePackages } from "./release/archives.mjs"

const execFile = promisify(execFileCallback)
const root = fileURLToPath(new URL("../", import.meta.url))
const archives = resolve(process.argv[2] ?? join(root, "dist/beta"))
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"))
const index = readJson(join(archives, "pack-index.json"))
const sourceCommit = readFileSync(join(archives, "source-commit.txt"), "utf8").trim()
assert.match(sourceCommit, /^[a-f0-9]{40}$/)
assert.equal(sourceCommit,
  execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim())
const packages = new Map()
const placed = new Set()
const sha256 = []

for (const artifact of index) {
  assert.equal(artifact.filename, basename(artifact.filename))
  const file = join(archives, artifact.filename)
  const bytes = readFileSync(file)
  const digest = createHash("sha512").update(bytes).digest("base64")
  assert.equal(artifact.integrity, `sha512-${digest}`)
  assert.equal(bytes.length, artifact.size)
  const files = execFileSync("tar", ["-tzf", file], { encoding: "utf8" }).trim().split("\n")
  assert.deepEqual(files.sort(), artifact.files.map((name) => `package/${name}`).sort())
  for (const entry of files) {
    assert.match(entry, /^package\/(LICENSE|README\.md|package\.json|dist\/(?:[\w-]+\/)*[\w.-]+\.(?:d\.ts|js))$/)
    assert.doesNotMatch(entry, /(?:test|fixture|tsconfig)\b/)
  }
  const manifest = JSON.parse(
    execFileSync("tar", ["-xOzf", file, "package/package.json"], { encoding: "utf8" }),
  )
  assert.equal(manifest.name, artifact.name)
  assert.equal(manifest.version, artifact.version)
  assert.equal(manifest.private, undefined)
  assert.equal(manifest.license, "MIT")
  assert.equal(manifest.type, "module")
  assert.match(manifest.engines.node, /22/)
  assert.deepEqual(manifest.publishConfig, { access: "public", tag: distTag(manifest.version) })
  assert.equal(manifest.homepage, "https://github.com/withseam/seam#readme")
  assert.equal(manifest.bugs.url, "https://github.com/withseam/seam/issues")
  assert.equal(manifest.repository.url, "git+https://github.com/withseam/seam.git")
  assert.equal(manifest.repository.directory, `packages/${artifact.directory}`)
  for (const [dependency, version] of Object.entries({
    ...manifest.dependencies,
    ...manifest.peerDependencies,
  })) {
    assert.doesNotMatch(version, /^(?:workspace:|file:|link:|\.|\/)/)
    assert.doesNotMatch(dependency, /^(?:seam-|drizzle-seam)/)
    if (dependency.startsWith("@withseam/")) {
      assert.equal(version, manifest.version)
      assert.ok(placed.has(dependency), `Publish ${dependency} before ${manifest.name}`)
    }
  }
  for (const entry of Object.values(manifest.exports ?? {})) {
    for (const path of [entry.types, entry.import]) {
      assert.ok(files.includes(path.replace("./", "package/")), `Missing export ${path}`)
    }
  }
  for (const path of Object.values(manifest.bin ?? {})) {
    assert.ok(files.includes(path.replace("./", "package/")), `Missing binary ${path}`)
  }
  assert.ok(files.includes("package/README.md") && files.includes("package/LICENSE"))
  placed.add(manifest.name)
  packages.set(manifest.name, { artifact, manifest, bytes })
  sha256.push(`${createHash("sha256").update(bytes).digest("hex")}  ${artifact.filename}`)
}
assert.equal(packages.size, releasePackages.length)
assert.deepEqual(packages.get("@withseam/core").manifest.dependencies, undefined)

// A read-only loopback registry serves the actual packuments and archives.
// Test projects request one scoped package by name and version, so npm must
// resolve its transitive Seam dependencies. No scoped requests go to npmjs.
const server = createServer((request, response) => {
  if (request.method !== "GET") return response.writeHead(405).end()
  const path = decodeURIComponent(new URL(request.url, endpoint).pathname.slice(1))
  const archive = index.find((item) => path === item.filename)
  if (archive) {
    return response.writeHead(200, { "content-type": "application/octet-stream" })
      .end(packages.get(archive.name).bytes)
  }
  const item = packages.get(path)
  if (!item) return response.writeHead(404).end()
  const { manifest, artifact } = item
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
    name: manifest.name,
    "dist-tags": { [distTag(manifest.version)]: manifest.version },
    versions: {
      [manifest.version]: {
        ...manifest,
        dist: { tarball: endpoint + artifact.filename, integrity: artifact.integrity },
      },
    },
  }))
})
server.listen(0, "127.0.0.1")
await once(server, "listening")
const endpoint = `http://127.0.0.1:${server.address().port}/`
const work = mkdtempSync(join(tmpdir(), "seam-beta-consumers-"))

try {
  const userconfig = join(work, "npmrc")
  writeFileSync(userconfig, `@withseam:registry=${endpoint}\n`)
  const env = { ...process.env, NPM_CONFIG_USERCONFIG: userconfig }
  for (const { artifact, manifest } of packages.values()) {
    const cwd = join(work, artifact.directory)
    mkdirSync(cwd)
    writeFileSync(join(cwd, "package.json"), '{"private":true,"type":"module"}\n')
    await execFile("npm", [
      "install", "--ignore-scripts", "--no-audit", "--no-fund", `${manifest.name}@${manifest.version}`,
    ], { cwd, env })
    const lock = readJson(join(cwd, "package-lock.json"))
    for (const [path, installed] of Object.entries(lock.packages)) {
      if (!path.includes("node_modules/@withseam/")) continue
      assert.ok(installed.resolved.startsWith(endpoint), `Unexpected source for ${path}`)
      assert.equal(installed.version, manifest.version)
      assert.match(path, /^node_modules\/@withseam\/[^/]+$/, "Duplicated nested Seam package")
    }
    if (manifest.name === "@withseam/core") {
      assert.deepEqual(Object.keys(lock.packages).filter(Boolean), ["node_modules/@withseam/core"])
    }
    const optionalPeers = Object.entries(manifest.peerDependenciesMeta ?? {})
      .filter(([, metadata]) => metadata.optional)
      .map(([name]) => {
        assert.ok(!lock.packages[`node_modules/${name}`], `Unexpected auto-install of ${name}`)
        return `${name}@${manifest.peerDependencies[name]}`
      })
    if (optionalPeers.length) {
      await execFile("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", ...optionalPeers],
        { cwd, env })
    }
    const imports = Object.keys(manifest.exports ?? {}).map(
      (key) => `import "${manifest.name}${key === "." ? "" : key.slice(1)}";`,
    )
    if (imports.length) {
      writeFileSync(join(cwd, "consumer.mts"), `${imports.join("\n")}\n`)
      await execFile(process.execPath, [
        join(root, "node_modules/typescript/bin/tsc"), "--strict", "--skipLibCheck",
        "--noUncheckedSideEffectImports", "--module", "NodeNext", "--target", "ES2022", "consumer.mts",
      ], { cwd })
      await execFile(process.execPath, ["consumer.mjs"], { cwd })
    }
    for (const binary of Object.keys(manifest.bin ?? {})) {
      assert.ok(existsSync(join(cwd, "node_modules/.bin", binary)), `Missing CLI ${binary}`)
    }
    await execFile("npm", [
      "publish", join(archives, artifact.filename), "--dry-run", "--offline", "--ignore-scripts",
      "--access", "public", "--tag", distTag(manifest.version), "--registry", endpoint,
    ], { cwd, env })
    console.log(`${manifest.name}@${manifest.version}: ${artifact.size} bytes, install and dry-run passed`)
  }
  writeFileSync(join(archives, "SHA256SUMS"), `${sha256.join("\n")}\n`)
} finally {
  server.close()
  rmSync(work, { recursive: true, force: true })
}
