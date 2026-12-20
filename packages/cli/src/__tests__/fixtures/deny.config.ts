import { store } from "./database.js"

export default () => ({
  stores: { db: store() },
  targets: [{ names: ["production"] }],
})
