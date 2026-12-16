import type { Datamodel, Field, Model } from "@prisma/dmmf"
import { assertIdentifier, type SqlColumn } from "@withseam/sql"

type Provider = "mysql" | "postgresql"
type ColumnType = SqlColumn["type"]

interface Column {
  readonly spec: Omit<SqlColumn, "precision">
  readonly values?: readonly string[]
  readonly timePrecision?: readonly [digits: number, mode: "round" | "either"]
}

interface Table {
  readonly model: string
  readonly name: string
  readonly primaryKey: readonly string[]
  readonly columns: readonly Column[]
}

const defaults: Readonly<Record<string, ColumnType>> = {
  String: "string",
  Int: "number",
  BigInt: "bigint",
  Float: "number",
  Decimal: "decimal",
  Boolean: "boolean",
  DateTime: "localDateTime",
  Bytes: "bytes",
  Json: "json",
}

const nativeTypes: Readonly<Record<Provider, Readonly<Record<string, ColumnType>>>> = {
  postgresql: {
    Text: "string",
    VarChar: "string",
    Char: "string",
    Uuid: "string",
    Citext: "string",
    Integer: "number",
    SmallInt: "number",
    BigInt: "bigint",
    DoublePrecision: "number",
    Real: "number",
    Decimal: "decimal",
    Boolean: "boolean",
    ByteA: "bytes",
    Json: "json",
    JsonB: "json",
    Date: "localDate",
    Timestamp: "localDateTime",
    Timestamptz: "instant",
  },
  mysql: {
    Text: "string",
    TinyText: "string",
    MediumText: "string",
    LongText: "string",
    VarChar: "string",
    Char: "string",
    Int: "number",
    UnsignedInt: "number",
    TinyInt: "number",
    UnsignedTinyInt: "number",
    SmallInt: "number",
    UnsignedSmallInt: "number",
    MediumInt: "number",
    UnsignedMediumInt: "number",
    Year: "number",
    BigInt: "bigint",
    UnsignedBigInt: "bigint",
    Double: "number",
    Float: "number",
    Decimal: "decimal",
    Binary: "bytes",
    VarBinary: "bytes",
    Blob: "bytes",
    TinyBlob: "bytes",
    MediumBlob: "bytes",
    LongBlob: "bytes",
    Json: "json",
    Date: "localDate",
    DateTime: "localDateTime",
    Timestamp: "instant",
  },
}

const typeNames: Readonly<Record<ColumnType, string>> = {
  string: "string",
  number: "number",
  bigint: "bigint",
  boolean: "boolean",
  decimal: "Decimal",
  bytes: "Bytes",
  instant: "Instant",
  localDateTime: "LocalDateTime",
  localDate: "LocalDate",
  json: "SeamValue",
}

function databaseDefault(field: Field, where: string): { generated: boolean; counter: boolean } {
  if (!field.hasDefaultValue) return { generated: false, counter: false }
  const value = field.default
  if (typeof value === "string" || typeof value === "boolean" || typeof value === "number")
    return { generated: true, counter: false }
  if (value && "name" in value) {
    switch (value.name) {
      case "autoincrement":
        return { generated: true, counter: true }
      case "now":
      case "dbgenerated":
        return { generated: true, counter: false }
      // Prisma fills these in the application. Seam inserts through the database.
      case "uuid":
      case "cuid":
      case "ulid":
      case "nanoid":
        return { generated: false, counter: false }
    }
  }
  throw new Error(`[seam-prisma] ${where}: unsupported default`)
}

function column(
  model: Model,
  field: Field,
  enums: ReadonlyMap<string, readonly string[]>,
  provider: Provider,
): Column {
  const where = `${model.name}.${field.name}`
  if (field.isList || (field.kind !== "scalar" && field.kind !== "enum")) {
    throw new Error(
      `[seam-prisma] ${where}: unsupported ${field.isList ? "list" : field.kind} field`,
    )
  }
  const native = field.nativeType?.[0]
  const values = field.kind === "enum" ? enums.get(field.type) : undefined
  if (field.kind === "enum" && !values?.length) {
    throw new Error(`[seam-prisma] ${where}: missing enum values for "${field.type}"`)
  }
  const types = native ? nativeTypes[provider] : defaults
  const typeName = native ?? field.type
  let type = values?.length
    ? "string"
    : Object.hasOwn(types, typeName)
      ? types[typeName]
      : undefined
  // Prisma emits BOOLEAN for this combination and TINYINT for Int @db.TinyInt.
  if (provider === "mysql" && native === "TinyInt" && field.type === "Boolean") type = "boolean"
  if (!type) throw new Error(`[seam-prisma] ${where}: unsupported ${provider} type "${typeName}"`)

  const { generated, counter } = databaseDefault(field, where)
  const spec = {
    name: assertIdentifier(field.dbName ?? field.name),
    type,
    nullable: !field.isRequired,
    generated,
    ...(provider === "mysql" && { autoIncrement: counter }),
    approximate: native === (provider === "mysql" ? "Float" : "Real"),
  }
  if (type !== "instant" && type !== "localDateTime") return { spec, values }

  // Prisma's default DateTime columns have precision 3 on both connectors.
  // With an explicit native type and no precision, use the database default.
  const digits = native ? Number(field.nativeType?.[1][0] ?? (provider === "mysql" ? 0 : 6)) : 3
  if (!Number.isInteger(digits) || digits < 0 || digits > 6) {
    throw new Error(`[seam-prisma] ${where}: unsupported fractional-second precision "${digits}"`)
  }
  return { spec, values, timePrecision: [digits, provider === "mysql" ? "either" : "round"] }
}

function table(
  model: Model,
  enums: ReadonlyMap<string, readonly string[]>,
  provider: Provider,
): Table {
  const name = assertIdentifier(model.dbName ?? model.name)
  if (model.schema) {
    throw new Error(`[seam-prisma] ${model.name}: explicit database namespaces are unsupported`)
  }
  // Relation objects are not stored columns. Their scalar foreign keys are,
  // even when Prisma marks them read-only in the client API.
  const fields = model.fields.filter((field) => field.kind !== "object")
  const columns = fields.map((field) => column(model, field, enums, provider))
  const byName = new Map(fields.map((field, index) => [field.name, columns[index]!.spec]))
  const keys =
    model.primaryKey?.fields ?? fields.filter((field) => field.isId).map((field) => field.name)
  if (keys.length === 0) throw new Error(`[seam-prisma] ${model.name}: a primary key is required`)
  const primaryKey = keys.map((key) => {
    const spec = byName.get(key)
    if (!spec || spec.approximate || spec.nullable) {
      throw new Error(`[seam-prisma] ${model.name}.${key}: unsupported primary key field`)
    }
    return spec.name
  })
  return { model: model.name, name, columns, primaryKey }
}

const quote = (value: string) => JSON.stringify(value)

/** Map Prisma's generator metadata once and emit SQL tables and resource handles from it. */
export function generateSchema(metadata: Datamodel, provider: Provider): string {
  const enums = new Map(
    metadata.enums.map(({ name, values }) => [
      name,
      values.map((value) => value.dbName ?? value.name),
    ]),
  )
  const tables = metadata.models.map((model) => table(model, enums, provider))
  const imports = new Set<string>()
  const fields = ({ spec, values }: Column) => {
    const type = typeNames[spec.type]
    if (type[0] === type[0]!.toUpperCase()) imports.add(type)
    const annotation = values ? values.map(quote).join(" | ") : type
    return `    ${quote(spec.name)}: ${annotation}${spec.nullable ? " | null" : ""}`
  }
  const resources = tables.map(({ model, name, columns }) => {
    const generated = columns
      .filter(({ spec }) => spec.generated)
      .map(({ spec }) => quote(spec.name))
    return `  [${quote(model)}]: resourceType<{\n${columns.map(fields).join("\n")}\n  }${
      generated.length ? `, ${generated.join(" | ")}` : ""
    }>(${quote(name)}),`
  })
  const sql = tables.map(({ name, primaryKey, columns }) => {
    const descriptions = columns.map(({ spec, timePrecision }) => {
      if (!timePrecision) return `    ${JSON.stringify(spec)},`
      const [digits, mode] = timePrecision
      const properties = JSON.stringify(spec).slice(1, -1)
      return `    { ${properties}, precision: fractionalPrecision(${digits}, ${quote(mode)}) },`
    })
    return `  { name: ${quote(name)}, primaryKey: ${JSON.stringify(primaryKey)}, columns: [\n${descriptions.join("\n")}\n  ] },`
  })
  const core = ["resourceType", ...[...imports].sort().map((name) => `type ${name}`)]
  const usesPrecision = tables.some(({ columns }) => columns.some((value) => value.timePrecision))
  return [
    "// Generated by seam-prisma. Regenerate from schema.prisma.",
    `import { ${core.join(", ")} } from "@withseam/core"`,
    `import { ${usesPrecision ? "fractionalPrecision, " : ""}type SqlTable } from "@withseam/sql"`,
    "",
    "export const prismaSchema = {",
    ...resources,
    "} as const",
    "",
    "export const prismaTables = [",
    ...sql,
    "] as const satisfies readonly SqlTable[]",
    "",
  ].join("\n")
}
