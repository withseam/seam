/**
 * Captures live in `.seam/captures/` in the project. The directory ignores
 * itself in git, holds the redaction key, and nothing in it is uploaded.
 */

import { createHmac, randomBytes } from "node:crypto"
import { link, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { CaptureFile } from "./model.js"

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const IGNORE = "# Seam captures and keys stay local.\n*\n"

export function checkName(name: string | undefined): string {
  if (!name || !NAME.test(name) || name.endsWith(".json")) {
    throw new Error(
      `[seam] invalid capture name ${JSON.stringify(name ?? "")}: use letters, digits, ".", "_" and "-"`,
    )
  }
  return name
}

/** A non-secret name for a key, so captures digested with different keys are never compared. */
export const keyId = (key: Buffer): string =>
  createHmac("sha256", key).update("seam key id").digest("hex").slice(0, 16)

async function plainDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 })
  if (!(await lstat(path)).isDirectory()) throw new Error(`[seam] ${path} must be a directory, not a link`)
}

export class Storage {
  readonly root: string
  readonly captures: string

  constructor(cwd: string) {
    this.root = join(cwd, ".seam")
    this.captures = join(this.root, "captures")
  }

  /** Creates the directory and makes git ignore all of it, whatever was there before. */
  async prepare(): Promise<void> {
    await plainDirectory(this.root)
    await plainDirectory(this.captures)
    await this.replace(join(this.root, ".gitignore"), IGNORE)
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
    const info = await lstat(file)
    if (!info.isFile() || (info.mode & 0o077) !== 0) {
      throw new Error(`[seam] ${file} must be a regular file that only its owner can read (chmod 600)`)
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
    await this.replace(path, `${JSON.stringify(file)}\n`, force, () => {
      throw new Error(`[seam] capture "${file.name}" already exists; use --force to replace it`)
    })
    return path
  }

  /**
   * Writes a new private file and moves it into place, which replaces a link
   * instead of following it. Without `overwrite`, an existing file is never
   * replaced, even by a concurrent writer.
   */
  private async replace(path: string, text: string, overwrite = true, exists?: () => never): Promise<void> {
    const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`
    await writeFile(temporary, text, { flag: "wx", mode: 0o600 })
    try {
      if (overwrite) await rename(temporary, path)
      else {
        try {
          await link(temporary, path)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST" && exists) exists()
          throw error
        }
      }
    } finally {
      await rm(temporary, { force: true })
    }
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
