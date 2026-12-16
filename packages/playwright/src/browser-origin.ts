export function browserOrigin(input: string): URL {
  if (typeof input !== "string") throw new Error("[@withseam/playwright] supply an HTTP(S) origin")
  let parsed: URL
  try {
    parsed = new URL(input)
  } catch {
    throw new Error("[@withseam/playwright] supply an HTTP(S) origin")
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("[@withseam/playwright] supply an HTTP(S) origin without a path or credentials")
  }
  return parsed
}
