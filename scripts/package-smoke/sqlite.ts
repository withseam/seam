import { createSeam, defineManifest, defineStore, expr, resourceType } from "@withseam/core"
import { sqlStore } from "@withseam/sql"
import { sqliteDialect } from "@withseam/sql/sqlite"

export async function main() {
  const dialect = sqliteDialect()
  try {
    await dialect.query(
      "CREATE TABLE tasks (id INTEGER PRIMARY KEY, status TEXT NOT NULL) STRICT",
      [],
    )
    const { tasks } = defineStore("db", {
      tasks: resourceType<{ id: bigint; status: string }, "id">(),
    })
    const open = defineManifest("open", (m) => ({
      task: m.entry("task", tasks, { id: expr.generated(), status: "open" }),
    }))
    const closed = open.extend("closed", (m) => m.update(open.handles.task, { status: "closed" }))
    const seam = createSeam({
      stores: { db: sqlStore({ dialect, tables: await dialect.introspect(["tasks"]) }) },
    })
    const before = await seam.setup(open)
    const id = before.get(open.handles.task, "id")
    if (id.status !== "observed" || id.value !== 1n)
      throw new Error("Expected the generated bigint key")
    if ((await seam.verify(closed, { before })).passed)
      throw new Error("An open task passed as closed")
    await dialect.query("UPDATE tasks SET status = ? WHERE id = ?", ["closed", id.value])
    if (!(await seam.verify(closed, { before })).passed)
      throw new Error("The closed task was not observed")
  } finally {
    await dialect.close()
  }
}
