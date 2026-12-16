import { describe, expect, test } from "vitest"
import { firebaseAuthStore, firestoreStore } from "../index.js"

describe("project and database ids", () => {
  test("an id that would change the request path is refused (ADR 0017)", () => {
    const projectId = "demo-test/../../projects/prod"
    expect(() => firestoreStore({ url: "http://x", projectId, collections: ["a"] })).toThrow(
      /not a valid id/,
    )
    expect(() => firebaseAuthStore({ url: "http://x", projectId })).toThrow(/not a valid id/)
    expect(() =>
      firestoreStore({
        url: "http://x",
        projectId: "demo-test",
        database: "../x",
        collections: ["a"],
      }),
    ).toThrow(/not a valid id/)
  })

  test("the names the guard sees are the paths the requests use", async () => {
    const docs = firestoreStore({ url: "http://x", projectId: "demo-test", collections: ["a"] })
    expect(await docs.target()).toMatchObject({ names: ["projects/demo-test/databases/(default)"] })
    const auth = firebaseAuthStore({ url: "http://x", projectId: "demo-test" })
    expect(await auth.target()).toMatchObject({ names: ["projects/demo-test"] })
  })
})
