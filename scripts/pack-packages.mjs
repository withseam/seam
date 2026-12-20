import { execFileSync } from "node:child_process"
import assert from "node:assert/strict"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { distTag } from "./release/archives.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const args = process.argv.slice(2)
const release = args.includes("--release")
const directories = args.filter((argument) => argument !== "--release")
if (directories.length > 1 || directories[0]?.startsWith("-")) {
  throw new Error("Usage: pack-packages.mjs [output directory] [--release]")
}
const output = resolve(directories[0] ?? join(root, "dist/packages"))
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"))
const { engines, homepage, repository, bugs } = readJson(join(root, "package.json"))
// The list is also in dependency order for an eventual release.
const allowlist = ["core", "sql", "drizzle", "prisma", "redis", "s3", "gcs", "firebase", "mailpit", "playwright", "cli"]
const packages = allowlist.map((directory) => ({
  directory,
  manifest: readJson(join(root, "packages", directory, "package.json")),
}))
for (const { directory, manifest } of packages) {
  assert.equal(manifest.name, `@withseam/${directory}`)
  assert.equal(manifest.private, true)
  assert.equal(manifest.license, "MIT")
  assert.equal(manifest.version, packages[0].manifest.version, "Seam versions must match")
}
let sourceCommit
let tag
if (release) {
  tag = distTag(packages[0].manifest.version)
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
  assert.equal(git("status", "--porcelain"), "", "Build release artifacts from a clean commit")
  sourceCommit = git("rev-parse", "HEAD")
}
const versions = new Map(packages.map(({ manifest }) => [manifest.name, manifest.version]))
const staging = mkdtempSync(join(tmpdir(), "seam-package-build-"))
const archives = []

try {
  execFileSync(
    process.execPath,
    [
      join(root, "node_modules/typescript/bin/tsc"),
      "-p",
      "tsconfig.build.json",
      "--outDir",
      staging,
    ],
    { cwd: root, stdio: "inherit" },
  )
  mkdirSync(output, { recursive: true })
  for (const { directory, manifest } of packages) {
    const dest = join(staging, directory)
    renameSync(join(dest, "src"), join(dest, "dist"))

    const exports = Object.fromEntries(
      Object.entries(manifest.exports ?? {}).map(([name, source]) => {
        if (typeof source !== "string" || !/^\.\/src\/.+\.ts$/.test(source)) {
          throw new Error(`${manifest.name} has an unsupported source export ${name}`)
        }
        const base = `./dist/${source.slice("./src/".length, -".ts".length)}`
        const entry = { types: `${base}.d.ts`, import: `${base}.js` }
        if (!Object.values(entry).every((path) => existsSync(join(dest, path)))) {
          throw new Error(`${manifest.name} did not emit both ESM and declarations for ${name}`)
        }
        return [name, entry]
      }),
    )
    for (const entry of Object.values(manifest.bin ?? {})) {
      if (typeof entry !== "string" || !/^\.\/dist\/[\w-]+\.js$/.test(entry)) {
        throw new Error(`${manifest.name} has an unsupported binary entry ${entry}`)
      }
      chmodSync(join(dest, entry), 0o755)
    }

    const resolveWorkspace = (ranges) => ranges && Object.fromEntries(
      Object.entries(ranges).map(([name, range]) => {
        if (!range.startsWith("workspace:")) return [name, range]
        const version = versions.get(name)
        if (range !== "workspace:*" || !version) {
          throw new Error(
            `${manifest.name} has an unsupported workspace dependency ${name}@${range}`,
          )
        }
        return [name, version]
      }),
    )

    const packaged = {
      name: manifest.name,
      version: manifest.version,
      ...(release ? { publishConfig: { access: "public", tag } } : { private: true }),
      description: manifest.description,
      license: manifest.license,
      type: "module",
      sideEffects: false,
      engines: manifest.engines ?? engines,
      homepage,
      repository: { ...repository, directory: `packages/${directory}` },
      bugs,
      files: ["dist"],
      exports,
      bin: manifest.bin,
      dependencies: resolveWorkspace(manifest.dependencies),
      peerDependencies: resolveWorkspace(manifest.peerDependencies),
      peerDependenciesMeta: manifest.peerDependenciesMeta,
    }
    writeFileSync(join(dest, "package.json"), `${JSON.stringify(packaged, null, 2)}\n`)
    copyFileSync(join(root, "LICENSE"), join(dest, "LICENSE"))
    const packageReadme = join(root, "packages", directory, "README.md")
    if (release) assert.ok(existsSync(packageReadme), `Missing README for ${manifest.name}`)
    copyFileSync(
      existsSync(packageReadme) ? packageReadme : join(root, "README.md"),
      join(dest, "README.md"),
    )
    const [archive] = JSON.parse(execFileSync(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--pack-destination", output, "--loglevel=error"],
      {
        cwd: dest,
        encoding: "utf8",
      },
    ))
    assert.equal(archive.name, manifest.name)
    assert.equal(archive.version, manifest.version)
    assert.equal(archive.filename, basename(archive.filename))
    archives.push({
      name: archive.name,
      version: archive.version,
      directory,
      filename: archive.filename,
      integrity: archive.integrity,
      size: archive.size,
      files: archive.files.map(({ path }) => path),
    })
    console.log(archive.filename)
  }
  writeFileSync(join(output, "pack-index.json"), `${JSON.stringify(archives, null, 2)}\n`)
  if (sourceCommit) writeFileSync(join(output, "source-commit.txt"), `${sourceCommit}\n`)
} finally {
  rmSync(staging, { recursive: true, force: true })
}
