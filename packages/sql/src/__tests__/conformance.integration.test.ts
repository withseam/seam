import { describe, test } from "vitest"
import { databases, required } from "./dialects.js"
import { sqlConformance } from "./sql-conformance.js"

for (const database of databases) {
  const name = `${database.name} (SEAM_TEST_${database.name.toUpperCase()}_URL)`
  if (!required(name, database.url)) {
    describe.skip(`${database.name}: Seam conformance`, () => test("skipped", async () => {}))
    continue
  }
  sqlConformance({
    name: database.name,
    ddl: database.kitDdl,
    connect: database.connect,
    target: {
      kind: "external",
      system: database.name === "mysql" ? "mysql" : "postgresql",
      endpoint: new URL(database.url!).host,
      names: [new URL(database.url!).pathname.slice(1)],
    },
  })
}
