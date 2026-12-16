# ADR 0018 — Typed manifests through resource and entry handles

Status: accepted (#42). Builds on ADR 0001 and ADR 0007.

## Context

A manifest named stores, resources and fields by string, with fields as `Record<string, unknown>`. A typo, a value of the wrong type, `generated()` on a column the database never fills, or a reference to a field that does not exist surfaced only when a store was bound or a run failed. Applications already describe their data: Drizzle tables, a Prisma schema, an adapter's fixed resources. Users should not write those types a second time.

Constraints:

- A manifest is not bound to an instance, so one manifest works with any sandbox.
- The core depends on no ORM.
- Stores without static types keep working through runtime checks.
- Runtime checks are never removed because types exist.
- Types never claim what TypeScript cannot guarantee.
- ADR 0007 still applies: type-checking cost is a design constraint.

## Decision

### 1. Resource handles

A store's resource types are described once and become handles:

```ts
const db = defineStore("db", drizzleSchema(schema)) // from Drizzle tables
const mail = defineStore("mail", mailpitSchema) // an adapter's fixed resources
const ext = defineStore("ext", { items: resourceType<{ id: string; qty: number }, "id">() }) // by hand
const rows = resource("db", "rows") // no static types: any field, checked at bind time
```

At run time a handle is only `{ store, resource }`. `defineStore` refuses values that are not resource types.

An unparameterized `Resource`, `EntryHandle` or `Manifest` has no fields and publishes no handles, so a helper typed with the bare names cannot silently switch checking off. Generic signatures use `AnyResource` as their constraint only, and the constraint for published handles is not exported. A resource type declared without fields (`{}`) accepts no fields at the type level; `resource(store, name)` is the way to get an untyped handle. The field types and the generated fields are phantom. A schema package supplies the descriptions, such as seam-drizzle's `drizzleSchema`, or an adapter's own schema such as `mailpitSchema`. The core only defines the shape.

### 2. Entry handles and declaration identity

`m.entry(key, resource, fields)` returns an entry handle.

- **References.** References are written `expr.ref(handle, "field")`, typed by the handle's resource. Field names and value types are checked, nullability included, across databases and stores.
- **Other uses.** `update`, `remove` and `inherited` take handles. `complete` and `absent` take a resource handle.

**A handle names one declaration, not a key.**

- The handle object issued by `entry()` is stored on the entry as its declaration, and inherited entries keep it.
- References, updates and removals are accepted only when the handle _is_ the declaration of a live entry of the manifest being defined. That holds in nested expressions and in scope conditions too.
- The following are refused when the manifest is defined:
  - a handle from another manifest, even with the same key, resource and store;
  - a handle from a sibling branch;
  - a handle of a removed entry;
  - a copied or forged handle.
- A handle from a common ancestor is accepted in every branch, because both inherit the same declaration.

Object identity was chosen over declaration ids, because it needs no id scheme, no registry and no extra field to keep consistent. It is a definition-time check only. Identity matching against stored data (ADR 0011) is unchanged and never sees handles.

### 3. Publishing handles

A definition may return an object of its handles. They are published as `manifest.handles`, merged with the parent's, so a child or another file reaches them as `parent.handles.customer`.

- Every returned handle must be a live entry of this manifest.
- A name the parent publishes keeps its handle; publishing a different handle under it is refused.
- The same handle under two names is allowed.
- A removed entry's handle stays published, and using it is refused. This keeps the type `Manifest<H & HandlesOf<R>>` and the runtime object in agreement.
- Returning nothing, or a single handle from a concise arrow, publishes nothing.
- A definition is synchronous. Anything else it returns, such as a promise from an `async` callback, is refused both by the types and at run time, so later entries cannot be lost silently.
- Published handles are immutable. All own keys are kept, including symbol keys and `__proto__`.
- If the definition's return type is an interface or a union, the published type may be `{}` while the runtime publishes the handles. The types then claim less than the runtime, which is safe.

A parent does not have to publish every entry. For one it did not publish, `m.inherited(key, resource)` returns the inherited declaration. The resource is required and checked when the manifest is defined.

The earlier draft had three ways to reach a parent's handles: an untyped `inherited(key)`, a callback parameter for `extend`, and `parent.handles`. Two remain: `parent.handles` and `inherited(key, resource)`. An untyped store passes `resource(store, name)`, so having no static types never skips the provenance check.

### 4. Field inputs

Field inputs are shallow per field, as ADR 0007 requires:

- a field accepts its value type, an `Expr` of that type, or the JavaScript form a literal normalizes from (`Date`, `Uint8Array`);
- `generated()` is accepted only on the resource's generated fields;
- an update accepts `generated()` on generated fields, to re-declare a generated value in its layer (ADR 0013); scope conditions never accept it;
- rules are checked by their value type (`rule.integer` is a `number`, not a `bigint`).

Nothing is required at compile time: an entry may omit fields, because verification does not need them. Setup completeness stays a runtime check.

### 5. Physical column names

Fields are the store's physical names: SQL columns, not Drizzle property names (`customerId: integer("customer_id")` is the field `customer_id`). Records, observations, failure messages and snapshots all use one name per field, and no translation layer can disagree with the store.

The same rule applies to a future Prisma schema: fields are the `@map` and `@@map` names. Drizzle's `casing` option, which derives column names at query time, is not supported. Its physical names are not in the table definition.

### 6. What is checked where

| Stage                   | Checks                                                                                                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Compile time**        | handle kinds; field names; value types and nullability of literals, rules and references; `generated()` only on generated fields; enum literals; references across stores                           |
| **Manifest definition** | declaration identity of every handle (references, updates, removals, scopes, published handles); duplicate keys; at least one locating field; the `inherited` resource                              |
| **Store binding**       | the adapter has the resource; declared field types (for example, whether a PostgreSQL `timestamp` holds instants or local values); generated fields as the store defines them; event kinds; secrets |
| **Verification**        | values, rule membership, identities, scopes, removals and windows, as before (ADR 0010, 0011)                                                                                                       |

TypeScript cannot know some things, so the types are deliberately loose there and the later stages decide:

- Drizzle's types do not record `withTimezone`, so a PostgreSQL `timestamp` is typed `Instant | LocalDateTime`.
- Drizzle's types do not tell `.default()` from `$onUpdateFn`, so a column with only `$onUpdateFn` is typed as generated. Binding refuses `generated()` on it.
- `$defaultFn` is not generated, because it runs in the application, which Seam bypasses.
- A hand-written `resourceType` is trusted only until binding compares it with the store.

### 7. Type-checking cost

`scripts/type-bench.mjs` measures it. The synthetic Drizzle schema has 15 columns per table. Each entry references the previous one, and a mail in another store follows every tenth entry. The figures compare against the string builder of the previous version, on equivalent manifests.

| Case (200 tables unless noted)   | Instantiations | Check time | Strings: instantiations / time |
| -------------------------------- | -------------- | ---------- | ------------------------------ |
| schema only                      | 69 k           | 0.09 s     | 33 k / 0.25 s                  |
| 200 entries over all 200 tables  | 1.77 M         | 0.93 s     | 33 k / 0.99 s*                 |
| 1,000 entries                    | 2.07 M         | 1.39 s     | 33 k / 0.22 s                  |
| 2,000 entries                    | 2.44 M         | 2.80 s     | 33 k / 0.41 s                  |
| 200 entries, 50 layers           | 1.88 M         | 0.91 s     | 33 k / 0.13 s                  |
| 200 entries + 500 in a loop      | 1.77 M         | 0.89 s     | 33 k / 0.13 s                  |
| 50 tables, 200 entries           | 0.54 M         | 0.26 s     | 26 k / 0.08 s                  |
| 400 tables, 200 entries over 200 | 1.79 M         | 1.02 s     | 42 k / 0.29 s                  |

\* The first run, with a cold cache. The strings column was measured on the previous main with the same generator.

The merge candidate was also measured on Node 22 and 24. The 200-entry case
on Node 22 used 1,777,307 instantiations and 254,619 KB. The 1,000-entry case
used 2,101,655 instantiations and approximately 262,000 KB on either Node
version. Check times on that run were 4.3 s and 6.3–6.9 s respectively.

**Growth:**

- **Per table used:** about 8.5 k instantiations. A table that no manifest uses costs nothing.
  - Drizzle's own `InferSelectModel` costs about 5.5 k per table (1.09 M for 200 tables), so most of this is the work of materializing Drizzle's table types. The strings baseline never materializes them. An application pays that cost already only if its typed query code is in the same TypeScript program as the tests; otherwise the test project pays it.
  - The mapping adds about 3 k per table. A lookup table replaced a chain of conditional types.
- **Per entry:** about 0.4 k.
- **Layers and loops:** close to nothing.

Two choices keep unused tables free:

- `defineStore` and `drizzleSchema` do not constrain their argument to resource types. A constraint made the compiler expand every table up front, which cost 1.1–1.6 M instantiations for a schema-only file.
- Non-table exports of a schema module map to `undefined`, so a manifest cannot name a relation.

CI runs the bench at 200 tables and 1,000 entries, with limits of 2.4 million instantiations and 360,000 KB of memory. `typecost` keeps a separate limit for the core. The limits are never raised to absorb a regression.

### 8. Alternatives considered

- **A builder generic over the store map** (`defineManifest<Stores>()`, strings typed by `Stores["db"]["users"]`). References by entry key need a key-to-resource map that grows with every entry. The alternative is to leave references untyped, which is the main gap.
- **Code generation** (`seam generate` from a schema or a database). This adds a build step that can drift from its source. It remains the way to provide `resourceType`s where no TypeScript schema exists, such as plain SQL introspection or Prisma's generator, and feeds the same handles.
- **Inference from a Seam instance** (`typeof seam`). This binds manifests to an instance, which violates the first constraint.

### 9. Other ORMs and custom stores

A schema package maps its source to `ResourceType`s: field value types, nullability, generated fields and the physical resource name.

- **Prisma:** a generator emits them.
- **Kysely:** from its `DB` interface, if its column types identify the Seam value type; otherwise by introspection.
- **Runtime stores:** from the store's state type.
- **Custom stores:** `resourceType` by hand.

Nothing in the core changes per source.

## Consequences

- Manifests are written with handles; the string builder is removed.
- A new entry can reference only an earlier or inherited declaration. An inherited update can still introduce a cycle, including a self-reference, which planning explicitly refuses. Declaration-order properties are tested over every writable order in which each new entry reference follows its target.
- Mistakes that earlier runs caught only at binding or verification, such as a misspelled field, a wrong value type or `generated()` on a column the database never fills, are caught at compile time.
- Type-checking cost grows with the tables a test suite uses. The bench keeps it visible.
