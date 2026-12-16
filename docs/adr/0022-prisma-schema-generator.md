# ADR 0022 — Generate Seam schema metadata from Prisma ORM 7

Status: proposed (#74). Uses ADR 0008, ADR 0016 and ADR 0018.

## Context

Prisma describes both stored columns and client behavior. Seam needs the
physical schema to write fixtures and read evidence with the same SQL adapter
used for Drizzle and database introspection. Prisma's client types can hide
important differences. For example, Prisma's `DateTime` can describe either
a local SQL timestamp or an instant.

## Decision

Use the Prisma ORM 7 custom generator protocol. `seam-prisma` runs at
`prisma generate` time and reads the datasource and DMMF datamodel. It
emits one TypeScript file with `prismaSchema` resource types and
`prismaTables` descriptions. Both exports come from the same mapping of
provider, native types, physical names, keys, nullability and defaults.
No generator or Prisma Client code is needed at test runtime.

Within a resource, fields and enum literals use the database names.
Scalar foreign keys are retained even when Prisma marks them read-only.
Relation objects stay outside the column list. Only a database default
allows `generated()`. Client-managed defaults and `@updatedAt` alone
require an explicit fixture value when the database does not fill them.

The first implementation targets Prisma 7.10.1 and the existing MySQL and
PostgreSQL dialects. Provider and native type information decide Seam's
value type and temporal precision. MySQL's timestamp rounding depends on
the live SQL mode, so the generated metadata uses the same conservative
precision mode as the Drizzle integration.

## Consequences

- A project runs generation again after schema changes and applies its
  migrations to the test database.
- Ignored or unsupported fields that Prisma omits from DMMF are outside the
  generated contract. Visible unsupported types and scalar lists are
  refused. Explicit database namespaces and models without a primary key
  are outside the supported SQL schema.
- Prisma ORM 8 has a separate contract toolchain. Its integration requires a
  separate evaluation.

[Prisma 7 generators](https://www.prisma.io/docs/orm/v7/prisma-schema/overview/generators)
· [DMMF metadata](https://github.com/prisma/prisma/blob/7.10.1/packages/dmmf/src/dmmf.ts)
· [Prisma schema reference](https://www.prisma.io/docs/orm/v7/reference/prisma-schema-reference)
