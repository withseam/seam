/**
 * The seam command (ADR 0033). Each invocation is one process: it reads
 * what it needs, writes its result and exits. There are no sessions.
 *
 * Exit codes: 0 complete, 2 done but something was not read completely
 * (uncertain), 1 error.
 */

import { capture, complete } from "./capture.js"
import { loadConfig } from "./config.js"
import { diff, withRelated } from "./diff.js"
import { checkName, Storage } from "./storage.js"
import { captureText, diffText } from "./text.js"

export interface Io {
  readonly cwd: string
  out(text: string): void
  err(text: string): void
  readonly now?: () => Date
}

const HELP = `Usage: seam <command> [options]

Commands:
  capture <name>      Read every configured store and save the state as <name>
  diff <from> <to>    Show the net changes between two captures
  list                List saved captures
  rm <name>           Delete a capture

Options:
  --config <file>     Configuration module (default: seam.config.{ts,mts,js,mjs})
  --json              Machine-readable output
  --force             Replace an existing capture

Captures are stored in .seam/captures/, which git ignores.
Exit codes: 0 complete, 2 uncertain (something was not read completely), 1 error.`

interface Parsed {
  readonly args: string[]
  readonly json: boolean
  readonly force: boolean
  readonly config?: string
}

function parse(argv: readonly string[]): Parsed {
  const args: string[] = []
  let json = false
  let force = false
  let config: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === "--json") json = true
    else if (a === "--force") force = true
    else if (a === "--config") {
      config = argv[++i]
      if (!config) throw new Error("[seam] --config needs a file")
    } else if (a.startsWith("--config=")) config = a.slice("--config=".length)
    else if (a === "-h" || a === "--help") args.unshift("help")
    else if (a.startsWith("-")) throw new Error(`[seam] unknown option ${a}`)
    else args.push(a)
  }
  return { args, json, force, ...(config ? { config } : {}) }
}

export async function main(argv: readonly string[], io: Io): Promise<number> {
  try {
    return await run(parse(argv), io)
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error))
    return 1
  }
}

async function run({ args, json, force, config }: Parsed, io: Io): Promise<number> {
  const [command, ...rest] = args
  const storage = new Storage(io.cwd)
  const arity = (n: number) => {
    if (rest.length !== n) throw new Error(`[seam] ${command} takes ${n} argument${n === 1 ? "" : "s"}\n\n${HELP}`)
  }
  switch (command) {
    case "capture": {
      arity(1)
      const name = checkName(rest[0])
      if (!force && storage.exists(name)) {
        throw new Error(`[seam] capture "${name}" already exists; use --force to replace it`)
      }
      const loaded = await loadConfig(io.cwd, config)
      const file = await capture(name, loaded, await storage.key(), (io.now ?? (() => new Date()))())
      const path = await storage.write(file, force)
      const ok = complete(file)
      if (json) {
        io.out(
          JSON.stringify({
            format: "seam-capture-summary/1",
            name: file.name,
            path,
            complete: ok,
            stores: Object.fromEntries(
              Object.entries(file.stores).map(([n, s]) => [
                n,
                s.status === "captured"
                  ? {
                      status: s.status,
                      startedAt: s.startedAt,
                      endedAt: s.endedAt,
                      tables: s.tables.map((t) => ({
                        name: t.name,
                        status: t.status,
                        reasons: t.reasons,
                        rows: t.rows?.length ?? null,
                      })),
                    }
                  : s,
              ]),
            ),
          }),
        )
      } else io.out(captureText(file, path))
      return ok ? 0 : 2
    }
    case "diff": {
      arity(2)
      const [a, b] = await Promise.all([storage.read(checkName(rest[0])), storage.read(checkName(rest[1]))])
      const result = withRelated(diff(a, b), a, b)
      io.out(json ? JSON.stringify(result) : diffText(result))
      return result.certain ? 0 : 2
    }
    case "list": {
      arity(0)
      const files = await storage.list()
      if (json) {
        io.out(
          JSON.stringify(
            files.map((f) => ({ name: f.name, createdAt: f.createdAt, complete: complete(f) })),
          ),
        )
      } else {
        io.out(
          files.length
            ? files
                .map((f) => `${f.name}\t${f.createdAt}${complete(f) ? "" : "\tincomplete"}`)
                .join("\n")
            : "No captures.",
        )
      }
      return 0
    }
    case "rm": {
      arity(1)
      await storage.remove(checkName(rest[0]))
      if (!json) io.out(`Removed "${rest[0]}".`)
      return 0
    }
    case undefined:
    case "help":
      io.out(HELP)
      return command ? 0 : 1
    default:
      throw new Error(`[seam] unknown command "${command}"\n\n${HELP}`)
  }
}
