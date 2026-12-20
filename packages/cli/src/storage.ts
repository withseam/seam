/**
 * Captures live in `.seam/captures/` in the project. The directory ignores
 * itself in git, holds the redaction key, and nothing in it is uploaded.
 */

import { randomBytes } from "node:crypto"
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { CaptureFile } from "./model.js"

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

export function checkName(name: string | undefined): string {
  if (!name || !NAME.test(name) || name.endsWith(".json")) {
    throw new Error(
      `[seam] invalid capture name ${JSON.stringify(name ?? "")}: use letters, digits, ".", "_" and "-"`,
    )
  }
  return name
}

export class Storage {
  readonly root: string
  readonly captures: string

  constructor(cwd: string) {
    this.root = join(cwd, ".seam")
    this.captures = join(this.root, "captures")
  }

  /** Creates the directory, ignored by git, with a private redaction key. */
  async prepare(): Promise<void> {
    await mkdir(this.captures, { recursive: true })
    const ignore = join(this.root, ".gitignore")
    if (!existsSync(ignore)) await writeFile(ignore, "# Seam captures and keys stay local.\n*\n")
  }

  /** The key for redaction digests. Captures compared together must share it. */
  async key(): Promise<Buffer> {
    await this.prepare()
    const file = join(this.root, "key")
    try {
      await writeFile(file, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
    const text = (await readFile(file, "utf8")).trim()
    if (!/^[0-9a-f]{64}$/.test(text)) throw new Error(`[seam] ${file} is not a Seam key`)
    return Buffer.from(text, "hex")
  }

  path(name: string): string {
    return join(this.captures, `${checkName(name)}.json`)
  }

  exists(name: string): boolean {
    return existsSync(this.path(name))
  }

  async write(file: CaptureFile, force: boolean): Promise<string> {
    await this.prepare()
    const path = this.path(file.name)
    try {
      await writeFile(path, `${JSON.stringify(file)}\n`, { flag: force ? "w" : "wx", mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error(`[seam] capture "${file.name}" already exists; use --force to replace it`)
      }
      throw error
    }
    return path
  }

  async read(name: string): Promise<CaptureFile> {
    const path = this.path(name)
    let text: string
    try {
      text = await readFile(path, "utf8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(`[seam] no capture named "${name}"`)
      }
      throw error
    }
    const file = JSON.parse(text) as CaptureFile
    if (file.format !== "seam-capture/1") {
      throw new Error(`[seam] ${path} is not a capture this version can read`)
    }
    return file
  }

  async list(): Promise<CaptureFile[]> {
    if (!existsSync(this.captures)) return []
    const names = (await readdir(this.captures))
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.slice(0, -".json".length))
      .filter((n) => NAME.test(n))
    const files = await Promise.all(names.map((n) => this.read(n)))
    return files.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
  }

  async remove(name: string): Promise<void> {
    if (!this.exists(name)) throw new Error(`[seam] no capture named "${name}"`)
    await rm(this.path(name))
  }
}
