import { expect, test, vi } from "vitest"
import { createSeam, defineManifest, resource } from "@withseam/core"
import { mysqlDialect } from "../mysql.js"
import { postgresDialect } from "../postgres.js"
import { sqlStore } from "../store.js"
import { databases } from "./dialects.js"

test.each(["host", "hostaddr", "port"])(
  "PostgreSQL refuses the %s URL option rather than using a different target for validation",
  (option) => {
    expect(() =>
      postgresDialect({ connectionString: `postgres://localhost/seam_test?${option}=127.0.0.1` }),
    ).toThrow(/put the host and port in the URL authority/)
  },
)

test.each(["socketPath", "stream"])(
  "MySQL refuses %s URL options that would bypass the network endpoint",
  (option) => {
    expect(() => mysqlDialect({ uri: `mysql://localhost/seam_test?${option}=unused` })).toThrow(
      /network endpoint overrides/,
    )
  },
)

test("TCP SQL dialects require a network host in the URL", () => {
  expect(() => postgresDialect({ connectionString: "postgres:///seam_test" })).toThrow(
    /network host/,
  )
  expect(() => mysqlDialect({ uri: "mysql:///seam_test" })).toThrow(/network host/)
})

for (const { name, url } of databases) {
  const port = name === "postgres" ? "5432" : "3306"
  const address = url ? new URL(url) : undefined
  const connect = (uri: string) =>
    name === "postgres" ? postgresDialect({ connectionString: uri }) : mysqlDialect({ uri })
  test.skipIf(!address || (address.port !== "" && address.port !== port))(
    `${name} matches claims with implicit and explicit default ports`,
    async () => {
      address!.port = port
      const explicit = connect(address!.href)
      address!.port = ""
      vi.stubEnv("PGPORT", "1")
      const implicit = connect(address!.href)
      const table = `seam_route_${crypto.randomUUID().replaceAll("-", "")}`
      try {
        await explicit.query(`CREATE TABLE ${table} (id INT PRIMARY KEY)`, [])
        const tables = await explicit.introspect([table])
        const seam = createSeam({
          stores: {
            one: sqlStore({ dialect: explicit, tables }),
            two: sqlStore({ dialect: implicit, tables }),
          },
        })
        const expected = defineManifest("overlap", (m) => m.absent(resource("one", table), {}))
        await expect(seam.verify(expected)).rejects.toThrow(/stores "one" and "two" overlap/)
      } finally {
        await explicit.query(`DROP TABLE IF EXISTS ${table}`, [])
        await Promise.all([explicit.close(), implicit.close()])
        vi.unstubAllEnvs()
      }
    },
  )
}
