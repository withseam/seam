#!/usr/bin/env node
import { main } from "./main.js"

const code = await main(process.argv.slice(2), {
  cwd: process.cwd(),
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
})
// Exiting before a pipe drains would cut the output short.
await Promise.all(
  [process.stdout, process.stderr].map((stream) => new Promise((done) => stream.write("", done))),
)
// Stores have no close in the protocol; exiting releases every connection.
process.exit(code)
