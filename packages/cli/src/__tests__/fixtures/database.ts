import { sqlStore, type Dialect, type SqlStore } from "@withseam/sql"
import { mysqlDialect } from "@withseam/sql/mysql"
import { postgresDialect } from "@withseam/sql/postgres"

export const NAMESPACE = "seam_cli_test"

/** Dialects opened by the fixtures, closed by the tests. */
export const opened: Dialect[] = []

/** The database the test selected through SEAM_CLI_TEST_DB, in the CLI's own namespace. */
export function connect(): Dialect {
  const dialect =
    process.env.SEAM_CLI_TEST_DB === "mysql"
      ? mysqlDialect({ uri: namespaced(process.env.SEAM_TEST_MYSQL_URL!, "mysql") })
      : postgresDialect({ connectionString: namespaced(process.env.SEAM_TEST_POSTGRES_URL!, "postgres") })
  opened.push(dialect)
  return dialect
}

export function namespaced(url: string, kind: "mysql" | "postgres"): string {
  const parsed = new URL(url)
  if (kind === "mysql") parsed.pathname = `/${NAMESPACE}`
  else parsed.searchParams.set("options", `-c search_path=${NAMESPACE}`)
  return parsed.href
}

/** The store a test suite would configure: it declares only the tables its manifests use. */
export const store = (): SqlStore => sqlStore({ dialect: connect(), tables: [] })
