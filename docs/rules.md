# Value rules

Use a rule when a field can hold several correct values. Setup writes one
member of the set and checks the fixture. Verification checks whether the
value written by the application belongs to that same set.

- `rule.oneOf(["draft", "submitted"])` accepts one of the listed strings.
- `rule.matches(/^INV-[0-9]{4}$/, { sample: "INV-0042" })` uses the given
  sample for setup and checks the pattern during verification. The sample
  must match the pattern. Matching uses `RegExp.test` semantics without the
  stateful `g` and `y` flags.

Use `expr.rule` to put a custom `Rule<T>` in a manifest. The following
TypeScript example can run with the installed `@withseam/core` tarball in an
ESM project on Node 24. Save it as `invoice-rule.ts` and run
`node invoice-rule.ts`.

```ts
import { strict as assert } from "node:assert"
import { createSeam, defineManifest, defineStore, expr, memoryStore, resourceType } from "@withseam/core"
import type { Rule } from "@withseam/core"

const invoiceNumber: Rule<string> = {
  id: "invoiceNumber",
  valueType: "string",
  sample: () => "INV-0042",
  member: (value) =>
    typeof value === "string" && /^INV-[0-9]{4}$/.test(value)
      ? { ok: true }
      : { ok: false, reason: "expected INV- followed by four digits" },
}

const db = defineStore("db", {
  invoices: resourceType<{ id: string; number: string }>("invoices"),
})
const manifest = defineManifest("invoice", (m) => {
  const invoice = m.entry("invoice", db.invoices, { id: "invoice-1", number: expr.rule(invoiceNumber) })
  return { invoice }
})
const store = memoryStore({ invoices: { key: ["id"] } })
const seam = createSeam({ stores: { db: store } })

const fixture = await seam.setup(manifest)
const observed = fixture.get(manifest.handles.invoice, "number")
assert.equal(observed.status === "observed" && observed.value, "INV-0042")
store.update("invoices", { id: "invoice-1" }, { number: "INV-0007" })
assert.equal((await seam.verify(manifest)).passed, true)
store.update("invoices", { id: "invoice-1" }, { number: "broken" })
assert.equal((await seam.verify(manifest)).passed, false)
```

- `valueType` names a Seam value kind. It must agree with the field type and
  the sampler's output. Seam checks the kind before calling `member`.
- `sample(ctx)` returns a value that setup can write. For every supported
  context, the sample must satisfy `member` under the corresponding fixture
  check context. Test that property and include values that must fail.
- `member(value, ctx)` returns `{ ok: true }` or
  `{ ok: false, reason: string }`. Keep it deterministic for the same value
  and context. It can be called more than once during matching. Avoid mutable
  state, I/O, and random draws in membership. Use `ctx.random` in a sampler
  that needs randomness and `ctx.now` for the run's fixed reference time.
- `needsWindow: true` requires `verify(manifest, { window })` when the
  rule is evaluated against the application run. Use that window for
  membership and account for `ctx.precision` when the store rounds or
  truncates time. Setup uses its own single-instant window
  (`{ start: ctx.now, end: ctx.now }`) for sampling and fixture verification.
  See `rule.instantInWindow()`.

All rules have a sampler. A manifest still needs fixture-write and readback
support for its resources and scopes. A rule receives run context, without
access to values from other entries. Use `expr.ref` for equality with
another field. Use [`expr.concat`](concepts.md#values-references-and-scopes)
to build exact text from references. A rule cannot interpolate a live
reference into a sampled pattern.
