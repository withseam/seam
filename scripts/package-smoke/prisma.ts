import {
  Bytes,
  Decimal,
  LocalDateTime,
  createSeam,
  defineManifest,
  defineStore,
  expr,
  type Manifest,
} from "@withseam/core"
import { sqlStore, type Dialect, type SqlTable } from "@withseam/sql"
import { mysqlDialect } from "@withseam/sql/mysql"
import { postgresDialect } from "@withseam/sql/postgres"
import { prismaSchema as mysqlSchema, prismaTables as mysqlTables } from "./mysql/schema.js"
import {
  prismaSchema as postgresSchema,
  prismaTables as postgresTables,
} from "./postgres/schema.js"

const mysql = defineStore("db", mysqlSchema)
const postgres = defineStore("db", postgresSchema)
const values = {
  account_id: expr.generated(),
  display_name: null,
  balance: new Decimal("125.25"),
  local_at: expr.generated(),
  absolute_at: expr.generated(),
  updated_at: new LocalDateTime("2026-10-14T10:00:00"),
  avatar: new Bytes(new Uint8Array([0, 255])),
  confidence: null,
  state: "open",
} as const

const mysqlContract = defineManifest("mysql", (m) => {
  const account = m.entry("account", mysql.Account, {
    ...values,
    app_id: "app-id",
    is_enabled: true,
    severity_tiny: 2,
  })
  m.entry("note", mysql.Note, {
    account_id: expr.ref(account, "account_id"),
    note_number: 1,
    text: "saved",
  })
  const invalid = () => {
    // @ts-expect-error cuid() is evaluated by Prisma Client, not the database
    m.entry("prisma-default", mysql.Account, { app_id: expr.generated() })
    // @ts-expect-error Boolean @db.TinyInt maps to MySQL BOOLEAN.
    m.entry("boolean-as-number", mysql.Account, { is_enabled: 1 })
    // @ts-expect-error Int @db.TinyInt is a numeric TINYINT.
    m.entry("integer-as-boolean", mysql.Account, { severity_tiny: true })
  }
  void invalid
})

const postgresContract = defineManifest("postgres", (m) => {
  const account = m.entry("account", postgres.Account, {
    ...values,
    app_uuid: "1f346f8e-247a-439d-9ece-52500ffb3cb2",
    db_uuid: expr.generated(),
  })
  m.entry("note", postgres.Note, {
    account_id: expr.ref(account, "account_id"),
    note_number: 1,
    text: "saved",
  })
  const invalid = () => {
    // @ts-expect-error the SQL name is display_name
    m.entry("unmapped-field", postgres.Account, { displayName: "Kim" })
    // @ts-expect-error uuid() is evaluated by Prisma Client, not the database
    m.entry("client-default", postgres.Account, { app_uuid: expr.generated() })
    // @ts-expect-error @updatedAt is evaluated by Prisma Client, not the database
    m.entry("client-updated", postgres.Account, { updated_at: expr.generated() })
    // @ts-expect-error the enum value stored in the database is "open"
    m.entry("unmapped-enum", postgres.Account, { state: "OPEN" })
    // @ts-expect-error nullable client fields do not imply nullable database IDs
    m.entry("null-id", postgres.Account, { account_id: null })
    // @ts-expect-error a zone-free value cannot be supplied for a timestamptz column
    m.entry("wrong-time", postgres.Account, { absolute_at: values.updated_at })
  }
  void invalid
})

/** Compare SQL metadata independently of omitted false options or list sort order. */
function comparable(tables: readonly SqlTable[]): string {
  return JSON.stringify(
    tables
      .map(({ name, primaryKey, columns }) => [
        name,
        primaryKey,
        columns
          .map((c) => [
            c.name,
            c.type,
            c.nullable,
            c.generated,
            c.autoIncrement ?? false,
            c.approximate ?? false,
            c.precision?.nanos.toString(),
            c.precision?.mode,
          ])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
      ])
      .sort(([a], [b]) => String(a).localeCompare(String(b))),
  )
}

async function exercise(
  dialect: Dialect,
  tables: readonly SqlTable[],
  contract: Manifest,
  ddl: readonly (readonly [create: string, drop: string])[],
  mutateNotes: string,
) {
  const seam = createSeam({ stores: { db: sqlStore({ dialect, tables }) } })
  const created: string[] = []
  try {
    await seam.verify(defineManifest("check-test-target", () => {}))
    for (const [create, drop] of ddl) {
      await dialect.query(create, [])
      created.unshift(drop)
    }
    const actual = comparable(await dialect.introspect(tables.map((table) => table.name)))
    const expected = comparable(tables)
    if (actual !== expected) {
      throw new Error(
        `Prisma schema differs from ${dialect.name} introspection\nactual: ${actual}\nexpected: ${expected}`,
      )
    }
    await seam.setup(contract)
    if (!(await seam.verify(contract)).passed) throw new Error("Prisma fixture did not round-trip")
    await dialect.query(mutateNotes, [])
    if ((await seam.verify(contract)).passed) throw new Error("A wrong note was accepted")
  } finally {
    try {
      for (const drop of created) await dialect.query(drop, [])
    } finally {
      await dialect.close()
    }
  }
}

export async function main(mysqlUrl?: string, postgresUrl?: string) {
  if (mysqlUrl) {
    const [{ name: account }, { name: note }] = mysqlTables
    await exercise(
      mysqlDialect({ uri: mysqlUrl }),
      mysqlTables,
      mysqlContract,
      [
        [
          `CREATE TABLE ${account} (
        account_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        app_id VARCHAR(40) NOT NULL, display_name VARCHAR(191), balance DECIMAL(14, 2) NOT NULL,
        state ENUM('draft','open') NOT NULL DEFAULT 'draft',
        local_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        absolute_at TIMESTAMP(4) NOT NULL DEFAULT CURRENT_TIMESTAMP(4),
        updated_at DATETIME(3) NOT NULL, avatar VARBINARY(32), confidence FLOAT,
        is_enabled BOOLEAN NOT NULL DEFAULT FALSE, severity_tiny TINYINT NOT NULL DEFAULT 0
      )`,
          `DROP TABLE ${account}`,
        ],
        [
          `CREATE TABLE ${note} (
        account_id BIGINT UNSIGNED NOT NULL, note_number INT NOT NULL, text VARCHAR(50) NOT NULL,
        PRIMARY KEY (note_number, account_id), FOREIGN KEY (account_id) REFERENCES ${account} (account_id)
      )`,
          `DROP TABLE ${note}`,
        ],
      ],
      `UPDATE ${note} SET text = 'wrong'`,
    )
  }
  if (postgresUrl) {
    const [{ name: account }, { name: note }] = postgresTables
    const enumName = account.replace(/_accounts$/, "_status")
    await exercise(
      postgresDialect({ connectionString: postgresUrl }),
      postgresTables,
      postgresContract,
      [
        [`CREATE TYPE ${enumName} AS ENUM ('draft','open')`, `DROP TYPE ${enumName}`],
        [
          `CREATE TABLE ${account} (
        account_id BIGSERIAL PRIMARY KEY, app_uuid UUID NOT NULL,
        db_uuid UUID NOT NULL DEFAULT gen_random_uuid(), display_name TEXT,
        balance NUMERIC(14, 2) NOT NULL, state ${enumName} NOT NULL DEFAULT 'draft',
        local_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        absolute_at TIMESTAMPTZ(4) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP(3) NOT NULL, avatar BYTEA, confidence REAL
      )`,
          `DROP TABLE ${account}`,
        ],
        [
          `CREATE TABLE ${note} (
        account_id BIGINT NOT NULL REFERENCES ${account} (account_id),
        note_number INT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (note_number, account_id)
      )`,
          `DROP TABLE ${note}`,
        ],
      ],
      `UPDATE ${note} SET text = 'wrong'`,
    )
  }
}
