#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import helper from "@prisma/generator-helper"
import { generateSchema } from "./schema.js"

helper.generatorHandler({
  onManifest: () => ({ prettyName: "Seam schema", defaultOutput: "./generated/seam" }),
  async onGenerate({ datasources, dmmf, generator }) {
    const [datasource] = datasources
    if (datasources.length !== 1 || !datasource) {
      throw new Error("[seam-prisma] generation requires exactly one datasource")
    }
    const provider = datasource.activeProvider
    if (provider !== "mysql" && provider !== "postgresql") {
      throw new Error(`[seam-prisma] unsupported datasource provider "${provider}"`)
    }
    if (datasource.schemas.length) {
      throw new Error("[seam-prisma] explicit database namespaces are unsupported")
    }
    const output = generator.output?.value
    if (!output) throw new Error("[seam-prisma] no generator output directory")

    const schema = generateSchema(dmmf.datamodel, provider)
    await mkdir(output, { recursive: true })
    await writeFile(join(output, "schema.ts"), schema)
  },
})
