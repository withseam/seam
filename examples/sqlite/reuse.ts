import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import { createSeam, defineManifest, expr, resource, rule } from "@withseam/core"
import { sqlStore } from "@withseam/sql"
import { sqliteDialect } from "@withseam/sql/sqlite"

const pcs = resource("db", "pcs")
const loans = resource("db", "loans")

function contracts(employee: bigint) {
  const out = defineManifest("checked out", (m) => {
    const pc = m.entry("pc", pcs, { id: expr.generated(), tag: "PC-A" })
    const loan = m.entry("loan", loans, {
      pc: expr.ref(pc, "id"),
      employee,
      ticket: rule.matches(/^L-[a-f0-9]{8}$/, { sample: "L-1234abcd" }),
      renewals: 2n,
      status: "out",
      // Deliberately weak. Only an independent consumer checks the encoded ID.
      path: rule.matches(/^pc\/[1-9][0-9]*$/, { sample: "pc/1" }),
    })
    m.complete(loans, { employee })
    return { pc, loan }
  })
  const returned = out.extend("returned", (m) => {
    m.update(out.handles.loan, { status: "returned" })
  })
  return { out, returned }
}

// Small in-process application API. Each login binds a fresh session to a local user.
function login(db: DatabaseSync) {
  const id = db.prepare("SELECT id FROM users WHERE name = 'Alex'").get()?.id
  assert.ok(typeof id === "number")
  const employee = BigInt(id)
  return {
    employee,
    checkout() {
      const pc = db.prepare("INSERT INTO pcs(tag) VALUES ('PC-A')").run().lastInsertRowid
      const ticket = "L-" + randomUUID().slice(0, 8)
      db.prepare("INSERT INTO loans(pc,employee,ticket,renewals,path) VALUES (?,?,?,2,?)").run(
        pc,
        employee,
        ticket,
        `pc/${pc}`,
      )
      return { status: 201, ticket }
    },
    checkin(ticket: string) {
      const row = db
        .prepare(
          "UPDATE loans SET status='returned' WHERE employee=? AND ticket=? AND status='out' RETURNING pc, renewals",
        )
        .get(employee, ticket)
      if (!row) throw new Error("No active loan for this employee")
      return { status: 200, pc: row.pc, renewals: row.renewals }
    },
  }
}

const shared = contracts(7n)
async function run(source: "api" | "fixture", employee: bigint, shift: boolean) {
  const dialect = sqliteDialect()
  const db = dialect.database
  try {
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL) STRICT;
      CREATE TABLE pcs(id INTEGER PRIMARY KEY, tag TEXT UNIQUE NOT NULL) STRICT;
      CREATE TABLE loans(pc INTEGER NOT NULL REFERENCES pcs(id), employee INTEGER NOT NULL REFERENCES users(id),
        ticket TEXT PRIMARY KEY, renewals INTEGER NOT NULL, path TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'out') STRICT;
    `)
    db.prepare("INSERT INTO users VALUES (?, 'Alex')").run(employee)
    if (shift) db.exec("INSERT INTO pcs(tag) VALUES ('spare')")
    const api = login(db)
    const { out, returned } = api.employee === 7n ? shared : contracts(api.employee)
    const tables = await dialect.introspect(["pcs", "loans"])
    const seam = createSeam({ stores: { db: sqlStore({ dialect, tables }) } })
    const response = source === "api" ? api.checkout() : undefined
    const before = response ? await seam.assert(out) : await seam.setup(out)
    await seam.assert(out, { before })
    const ticket = before.get(out.handles.loan, "ticket")
    if (ticket.status !== "observed" || typeof ticket.value !== "string")
      throw new Error("Missing ticket")
    if (response) assert.deepEqual(response, { status: 201, ticket: ticket.value })

    const pc = db.prepare("SELECT id FROM pcs WHERE tag='PC-A'").get()!.id
    const path = db.prepare("SELECT path FROM loans WHERE ticket=?").get(ticket.value)!.path
    const target = db.prepare("SELECT tag FROM pcs WHERE id=?").get(String(path).split("/")[1]!)
    assert.ok(target)
    const checkOwner = () => assert.equal(target.tag, "PC-A")
    if (shift && !response) {
      assert.equal(target.tag, "spare")
      assert.throws(checkOwner, assert.AssertionError)
    } else checkOwner()

    assert.deepEqual(api.checkin(ticket.value), { status: 200, pc, renewals: 2 })
    const result = await seam.verify(returned, { before })
    assert.ok(result.passed)
    const fields = result.coverage.entries.loan.fields
    assert.equal(fields.ticket.against, "observed")
    assert.equal(fields.status.redeclared, true)
    const checkRows = () => {
      const rows = db
        .prepare(
          "SELECT p.tag, l.status, l.renewals FROM loans l JOIN pcs p ON p.id=l.pc WHERE l.employee=?",
        )
        .all(employee)
      assert.deepEqual(
        rows.map((row) => ({ ...row })),
        [{ tag: "PC-A", status: "returned", renewals: 2 }],
      )
    }
    checkRows()
    if (response && !shift) {
      db.prepare("UPDATE loans SET renewals=0 WHERE ticket=?").run(ticket.value)
      assert.throws(checkRows, assert.AssertionError)
      assert.equal((await seam.verify(returned, { before })).coverage.verdict, "violated")
    }
    console.log(source, employee, "returned", pc, "path resolved to", target.tag)
  } finally {
    await dialect.close()
  }
}

await run("fixture", 7n, false) // Runs first, without prior API history.
await run("api", 7n, false)
await run("api", 7n, true)
await run("fixture", 7n, true) // Negative control. Both Seam checks pass but the path is stale.
await run("fixture", 9n, false) // New external identity, rebuilt contracts.
