import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { defineNuxtConfig } from "nuxt/config"

const artifacts = process.env.SEAM_NUXT_ARTIFACTS

export default defineNuxtConfig({
  compatibilityDate: "2026-12-01",
  devtools: { enabled: false },
  telemetry: false,
  ...(artifacts && {
    buildDir: join(artifacts, ".nuxt"),
    nitro: {
      output: { dir: join(artifacts, ".output") },
      prerender: { routes: ["/"] },
    },
  }),
  $test: {
    plugins: [
      {
        src: fileURLToPath(new URL("./test/runtime.client.ts", import.meta.url)),
        mode: "client",
      },
    ],
  },
})
