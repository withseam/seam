import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        pinia: fileURLToPath(new URL("pinia.html", import.meta.url)),
        zustand: fileURLToPath(new URL("zustand.html", import.meta.url)),
      },
    },
  },
})
