// Lists surviving and uncovered mutants from StrykerJS JSON reports (scripts/mutation.sh).
import { readFileSync } from "node:fs"
for (const name of process.argv.slice(2)) {
  const r = JSON.parse(readFileSync(`reports/mutation/${name}.json`, "utf8"))
  for (const [file, f] of Object.entries(r.files)) {
    const lines = f.source.split("\n")
    for (const m of f.mutants) {
      if (m.status !== "Survived" && m.status !== "NoCoverage") continue
      const l = m.location.start.line
      console.log(
        `${m.status.padEnd(10)} ${file.split("/").pop()}:${l} ${m.mutatorName}: ${lines[l - 1].trim().slice(0, 90)}  =>  ${(m.replacement ?? "").replace(/\s+/g, " ").slice(0, 70)}`,
      )
    }
  }
}
