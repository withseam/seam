import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const packageName = "@seam-release-fixture/stage-proof"
const stageId = "7c60519a-5c96-4264-8548-267e31f15dd9"
const fixtureToken = "loopback-stage-fixture"

function digest(algorithm, bytes, encoding = "hex") {
  return createHash(algorithm).update(bytes).digest(encoding)
}

function sendJson(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(body))
}

for (const [version, tag] of [
  ["0.2.0-beta.0", "beta"],
  ["0.2.0", "latest"],
]) {
  test(
    `npm stages and downloads the exact ${tag} candidate tarball`,
    { timeout: 60_000 },
    async (t) => {
      const directory = await mkdtemp(join(tmpdir(), "seam-npm-stage-"))
      t.after(() => rm(directory, { recursive: true, force: true }))
      const packageDirectory = join(directory, "fixture")
      const downloadDirectory = join(directory, "download")
      await Promise.all([mkdir(packageDirectory), mkdir(downloadDirectory)])
      await Promise.all([
        writeFile(
          join(packageDirectory, "package.json"),
          JSON.stringify({ name: packageName, version }),
        ),
        writeFile(join(packageDirectory, "index.js"), "export const fixture = true;\n"),
      ])

      const account = {
        id: stageId,
        packageName,
        version,
        tag,
        createdAt: "2026-01-01T00:00:00.000Z",
        actor: "fixture-maintainer",
        actorType: "user",
      }
      let candidate
      let staged
      const server = createServer(async (request, response) => {
        try {
          const url = new URL(request.url, "http://127.0.0.1")
          const route = `${request.method} ${decodeURIComponent(url.pathname)}`
          assert.equal(request.headers.authorization, `Bearer ${fixtureToken}`)

          switch (route) {
            case `GET /${packageName}`:
              return sendJson(response, 404, { error: "not_found" })
            case `POST /-/stage/package/${packageName}`: {
              assert.equal(staged, undefined)
              const chunks = []
              for await (const chunk of request) chunks.push(chunk)
              const body = JSON.parse(Buffer.concat(chunks))
              assert.equal(body.name, packageName)
              assert.deepEqual(body["dist-tags"], { [tag]: version })
              const { shasum, integrity } = body.versions[version].dist
              assert.equal(shasum, digest("sha1", candidate))
              assert.equal(integrity, `sha512-${digest("sha512", candidate, "base64")}`)
              const attachments = Object.values(body._attachments)
              assert.equal(attachments.length, 1)
              const [{ data, length }] = attachments
              staged = Buffer.from(data, "base64")
              assert.equal(length, candidate.length)
              assert.deepEqual(staged, candidate)
              return sendJson(response, 201, { stageId })
            }
            case "GET /-/stage":
              assert(staged)
              assert.deepEqual(Object.fromEntries(url.searchParams), {
                page: "0",
                perPage: "100",
                package: packageName,
              })
              return sendJson(response, 200, { items: [account], total: 1 })
            case `GET /-/stage/${stageId}`:
              assert(staged)
              return sendJson(response, 200, account)
            case `GET /-/stage/${stageId}/tarball`:
              assert(staged)
              response.writeHead(200, { "content-type": "application/octet-stream" })
              return response.end(staged)
            default:
              assert.fail(`Unexpected npm request ${route}`)
          }
        } catch (error) {
          sendJson(response, 500, { error: error.message })
        }
      })
      await new Promise((resolve, reject) => {
        server.once("error", reject)
        server.listen(0, "127.0.0.1", resolve)
      })
      t.after(() => new Promise((resolve) => server.close(resolve)))

      const host = `127.0.0.1:${server.address().port}`
      const registry = `http://${host}/`
      const userconfig = join(directory, "user.npmrc")
      const globalconfig = join(directory, "global.npmrc")
      await Promise.all([
        writeFile(
          userconfig,
          `@seam-release-fixture:registry=${registry}\n//${host}/:_authToken=${fixtureToken}\n`,
          { mode: 0o600 },
        ),
        writeFile(globalconfig, ""),
      ])
      const npm = async (cwd, ...args) => {
        const { stdout } = await execFileAsync(
          "npm",
          [
            ...args,
            "--json",
            "--registry",
            registry,
            "--userconfig",
            userconfig,
            "--globalconfig",
            globalconfig,
            "--cache",
            join(directory, "cache"),
            "--fetch-retries=0",
            "--update-notifier=false",
            "--ignore-scripts",
          ],
          { cwd, env: { PATH: process.env.PATH, HOME: directory }, timeout: 10_000 },
        )
        return stdout.trim()
      }

      assert.equal(await npm(directory, "--version"), "11.21.3")
      const [packed] = JSON.parse(await npm(packageDirectory, "pack", "--offline"))
      candidate = await readFile(join(packageDirectory, packed.filename))
      const published = JSON.parse(
        await npm(
          packageDirectory,
          "stage",
          "publish",
          `./${packed.filename}`,
          "--access=public",
          `--tag=${tag}`,
          "--provenance=false",
        ),
      )[packageName]
      assert.equal(published.stageId, stageId)
      assert.deepEqual(JSON.parse(await npm(directory, "stage", "list", packageName)), [account])
      assert.deepEqual(
        JSON.parse(await npm(directory, "stage", "view", published.stageId)),
        account,
      )

      const downloaded = JSON.parse(
        await npm(downloadDirectory, "stage", "download", published.stageId),
      )[packageName]
      assert.equal(downloaded.integrity, published.integrity)
      // The JSON summary uses the original pack filename. The actual download adds the stage ID.
      assert.equal(downloaded.filename, packed.filename)
      const downloadFilename = `${packed.filename.slice(0, -".tgz".length)}-${published.stageId}.tgz`
      assert.deepEqual(await readdir(downloadDirectory), [downloadFilename])
      assert.deepEqual(await readFile(join(downloadDirectory, downloadFilename)), candidate)
    },
  )
}
