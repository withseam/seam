import { afterEach, describe, expect, test, vi } from "vitest"
import "./fixtures/stores.js"
import {
  defineManifest,
  firebaseAuthStore,
  firestoreStore,
  gcsStore,
  mailpitStore,
  rule,
} from "../index.js"

const options = {}

function mockFetch(body: unknown) {
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(JSON.stringify(body), { status: 200 }))
}

afterEach(() => vi.restoreAllMocks())

describe("stores evaluate or reject value rules, never skip them (#28)", () => {
  test("GCS evaluates a rule on content_type instead of skipping it", async () => {
    mockFetch({ name: "a.png", contentType: "text/plain" })

    const result = await gcsStore({ baseUrl: "http://gcs.invalid" }).verify(
      "bucket",
      [{ key: "doc", columns: { name: "a.png", content_type: rule.email("x", "example.test") } }],
      options,
    )

    expect(result.failures).not.toHaveLength(0)
    expect(result.failures[0]?.path).toBe("gcs:bucket[doc].content_type")
  })

  test("GCS evaluates rules inside metadata", async () => {
    mockFetch({ name: "a.png", contentType: "image/png", metadata: { attempts: "abc" } })

    const result = await gcsStore({ baseUrl: "http://gcs.invalid" }).verify(
      "bucket",
      [{ key: "doc", columns: { name: "a.png", metadata: { attempts: rule.integer() } } }],
      options,
    )

    expect(result.failures.map((failure) => failure.path)).toEqual([
      "gcs:bucket[doc].metadata.attempts",
    ])
  })

  test("Firestore evaluates a rule at a leaf instead of comparing serialized JSON", async () => {
    mockFetch({ fields: { attempts: { integerValue: "7" } } })
    const store = firestoreStore({ projectId: "demo", emulatorUrl: "http://firestore.invalid" })

    const pass = await store.verify(
      "orders/o1",
      [{ key: "order", columns: { document: { attempts: rule.integer({ max: 10 }) } } }],
      options,
    )
    const fail = await store.verify(
      "orders/o1",
      [{ key: "order", columns: { document: { attempts: rule.integer({ max: 5 }) } } }],
      options,
    )

    expect(pass.failures).toEqual([])
    expect(fail.failures[0]?.path).toBe("firestore:orders/o1[order].attempts")
  })

  test("MailPit rejects a value rule at definition time", () => {
    mailpitStore({ apiUrl: "http://mailpit.invalid" })
    expect(() =>
      defineManifest((m) =>
        m.resource("notice", "mailpit", "messages", {
          to: "a@example.test",
          subject: rule.token(),
        }),
      ),
    ).toThrow(/column "subject" does not support value rules/)
  })

  test("Firebase Auth rejects a value rule at verification with an explicit message", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
    await expect(
      firebaseAuthStore({ emulatorUrl: "http://auth.invalid" }).verify(
        "users",
        [
          {
            key: "member",
            columns: { email: rule.email("x", "example.test"), password: "aaaaaa" },
          },
        ],
        options,
      ),
    ).rejects.toThrow(/"email" must be a literal at verification; value rules are not supported/)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
