import { store } from "./database.js"

export default () => ({ stores: { db: store() } })

export const capture = { redact: ["customers.email"] }
