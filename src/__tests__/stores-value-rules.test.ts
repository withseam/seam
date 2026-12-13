import { afterEach, describe, expect, test, vi } from "vitest"
import "./fixtures/stores.js"
import {
  defineManifest,
  setupManifest,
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
    ).toThrow(/generated_token at "subject" is not supported/)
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

  test("MailPit rejects a value rule nested in segment arrays", () => {
    expect(() =>
      defineManifest((m) =>
        m.resource("notice", "mailpit", "messages", {
          to: "a@example.test",
          subject: [["prefix-", rule.token()]] as never,
        }),
      ),
    ).toThrow(/generated_token at "subject\.0\.1" is not supported/)
  })

  test("Firestore reports the nested path of a failing rule", async () => {
    mockFetch({
      fields: {
        items: {
          arrayValue: { values: [{ mapValue: { fields: { attempts: { integerValue: "7" } } } }] },
        },
      },
    })

    const result = await firestoreStore({
      projectId: "demo",
      emulatorUrl: "http://firestore.invalid",
    }).verify(
      "orders/o1",
      [
        {
          key: "order",
          columns: { document: { items: [{ attempts: rule.integer({ max: 5 }) }] } },
        },
      ],
      options,
    )

    expect(result.failures[0]?.path).toBe("firestore:orders/o1[order].items[0].attempts")
  })

  test.each(["gcs", "firestore"])(
    "%s rejects store-assigned markers at definition time",
    (store) => {
      expect(() =>
        defineManifest((m) =>
          store === "gcs"
            ? m.resource("doc", "gcs", "bucket", {
                name: "a.png",
                content_type: rule.autoIncrement(),
              })
            : m.resource("doc", "firestore", "orders/o1", {
                document: { seq: rule.autoIncrement() },
              }),
        ),
      ).toThrow(/auto_increment at .* is not supported/)
    },
  )

  test.each([
    ["a non-string content_type", { content_type: 42 }, /"content_type" must resolve to a string/],
    [
      "non-canonical content_base64",
      { content_base64: "not base64!" },
      /"content_base64" must resolve to canonical base64/,
    ],
  ])("GCS setup rejects %s instead of replacing it with a default", async (_, columns, error) => {
    const fetchSpy = mockFetch({})
    const manifest = defineManifest((m) =>
      m.resource("doc", "gcs", "bucket", { name: "a.png", ...columns }),
    )

    await expect(setupManifest(manifest)).rejects.toThrow(error)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  test("a GCS rule produces a valid value at setup and verifies against it", async () => {
    const uploads: string[] = []
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input)
      if (init?.method === "POST") {
        uploads.push(url)
        return new Response("{}", { status: 200 })
      }
      return new Response(JSON.stringify({ name: "a.png", contentType: "image/png" }), {
        status: 200,
      })
    })
    const contentType = rule.token({ setupValue: "image/png", pattern: "^image/" })
    const manifest = defineManifest((m) =>
      m.resource("doc", "gcs", "bucket", { name: "a.png", content_type: contentType }),
    )

    await setupManifest(manifest)
    const verified = await gcsStore({ baseUrl: "http://127.0.0.1:4443" }).verify(
      "bucket",
      [{ key: "doc", columns: { name: "a.png", content_type: contentType } }],
      options,
    )

    expect(uploads).toHaveLength(1)
    expect(verified.failures).toEqual([])
  })
})
