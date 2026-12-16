/** Conformance checks for a single persistent resource type or event stream. */

import { systemClock } from "../context.js"
import { expr } from "../expr.js"
import { defineManifest } from "../manifest.js"
import { jsonOnly } from "../plan.js"
import type { TargetPattern } from "../sandbox.js"
import { resource, type EntryFields } from "../schema.js"
import { createSeam } from "../seam.js"
import type { Provenance, Snapshot } from "../snapshot.js"
import type { Filter, StoreRecord, StoreAdapter } from "../store.js"
import { valueEquals, valueKind } from "../values.js"
import type { TestApi } from "./conformance.js"

export interface ResourceConformanceHarness {
  /** Called after the runner's setup hook, which must leave the scope empty. */
  store(): StoreAdapter
  readonly resource: string
  readonly targets?: readonly TargetPattern[]
  /** A scope that matches the fixture and any extra resource. */
  readonly where: Filter
  /** Expected fixture values, excluding any store-generated fields to exercise. */
  readonly fixture: StoreRecord
  /** Changes a fixture value while keeping the resource in scope. */
  readonly changed: StoreRecord
  /** Produces a second resource in scope. Only an exact-key scope may omit it. */
  readonly extra?: StoreRecord
  /** Plays the application by inserting through the backing service, bypassing Seam. */
  insert(values: StoreRecord): Promise<void>
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

export function resourceConformanceSuite(
  name: string,
  harness: ResourceConformanceHarness,
  api: TestApi,
): void {
  const handle = resource("store", harness.resource)
  const start = () => {
    const store = harness.store()
    const spec = store.resources[harness.resource]
    check(spec, `the store did not declare ${harness.resource}`)
    const { discover, setup } = spec.capabilities
    check(setup && discover !== false, "the resource suite requires setup and discovery")
    const seam = createSeam({ stores: { store }, targets: harness.targets })
    const startedAt = systemClock.now()
    const fields: EntryFields<typeof handle> = {
      ...Object.fromEntries((spec.generated ?? []).map((field) => [field, expr.generated()])),
      ...harness.fixture,
    }
    const expected = defineManifest("resource", (m) => m.entry("sample", handle, fields))
    const complete = expected.extend("complete", (m) => m.complete(handle, harness.where))
    const verify = (manifest = expected) =>
      seam.verify(
        manifest,
        spec.kind === "event" ? { window: { start: startedAt, end: systemClock.now() } } : {},
      )
    const checkObservation = (snapshot: Snapshot, provenance: Provenance) => {
      const sample = snapshot.entries.sample
      check(sample?.identity === "bound", "the fixture did not bind a resource")
      for (const key of spec.key) {
        check(Object.hasOwn(sample.location, key), `the observation did not locate ${key}`)
      }
      for (const field of spec.secrets ?? []) {
        check(!Object.hasOwn(sample.fields, field), `the observation exposed secret ${field}`)
      }
      for (const [field, value] of Object.entries(harness.fixture)) {
        if (spec.secrets?.includes(field)) continue
        const observation = sample.fields[field]
        check(
          observation?.provenance === provenance && valueEquals(observation.value, value),
          `the observation of ${field} did not match the fixture`,
        )
      }
      for (const field of spec.generated ?? []) {
        check(sample.fields[field]?.provenance === provenance, `no observation of ${field}`)
      }
      for (const [field, { value }] of Object.entries(sample.fields)) {
        const declared = spec.fields?.[field]
        if (declared) {
          const kind = valueKind(value)
          check(
            kind === "null"
              ? declared.nullable
              : declared.type === "json"
                ? jsonOnly(value)
                : kind === declared.type,
            `the observation of ${field} is ${kind}, but the adapter declared ${declared.type}`,
          )
        }
      }
      return sample
    }
    return { seam, spec, discover, complete, expected, verify, checkObservation }
  }

  api.describe(`${name}: resource conformance`, () => {
    api.test("setup and application verification agree", async () => {
      const { seam, spec, expected, verify, checkObservation } = start()
      const fixture = await seam.setup(expected)
      check(fixture.verdict === "satisfied", "the fixture did not satisfy its own contract")
      const written = checkObservation(fixture, "materialized")
      if (spec.kind === "event") {
        check(
          (await verify()).snapshot.verdict === "violated",
          "a setup-created event was not excluded",
        )
        await harness.insert(harness.fixture)
      }
      const result = await verify()
      check(result.passed, "verification did not find the expected resource")
      const observed = checkObservation(result.snapshot, "observed")
      if (spec.kind !== "event") {
        check(
          valueEquals(written.location, observed.location),
          "setup and verification located different resources",
        )
        for (const field of spec.generated ?? []) {
          check(
            valueEquals(written.fields[field]!.value, observed.fields[field]!.value),
            `the generated value of ${field} changed between reads`,
          )
        }
      }
    })

    api.test("a changed declared value fails verification", async () => {
      const { verify } = start()
      await harness.insert({ ...harness.fixture, ...harness.changed })
      const result = await verify()
      check(result.snapshot.verdict === "violated", "a changed value did not violate the contract")
    })

    api.test("an absence fails after a matching resource is inserted", async () => {
      const { verify } = start()
      const absent = defineManifest("absent", (m) => m.absent(handle, harness.where))
      check((await verify(absent)).passed, "an empty scope did not satisfy the absence")
      await harness.insert(harness.fixture)
      check(
        (await verify(absent)).snapshot.verdict === "violated",
        "an existing resource did not violate the absence",
      )
    })

    const { extra } = harness
    api.test(
      extra
        ? "a complete scope detects an extra resource"
        : "a complete scope covers its exact key",
      async () => {
        const { complete, spec, verify } = start()
        if (!extra) {
          check(
            spec.key.every(
              (key) =>
                Object.hasOwn(harness.where, key) &&
                Object.hasOwn(harness.fixture, key) &&
                valueEquals(harness.where[key]!, harness.fixture[key]!),
            ),
            "the resource harness requires an extra record unless its scope covers exactly the fixture's key",
          )
        }
        await harness.insert(harness.fixture)
        check(
          (await verify(complete)).passed,
          "the single declared resource did not fill the scope",
        )
        if (!extra) return
        await harness.insert({ ...harness.fixture, ...extra })
        const result = await verify(complete)
        check(
          result.snapshot.verdict === "violated" &&
            result.failures.some((f) => f.kind === "unexpected"),
          "the complete scope did not report the extra resource",
        )
      },
    )

    api.test("whole-resource discovery agrees with the adapter's declaration", async () => {
      const { discover, verify } = start()
      const absent = defineManifest("unfiltered", (m) => m.absent(handle, {}))
      if (discover === "all") {
        await harness.insert(harness.fixture)
        check(
          (await verify(absent)).snapshot.verdict === "violated",
          "unfiltered discovery did not find the existing resource",
        )
      } else {
        const error = await verify(absent).then(
          () => undefined,
          (cause: unknown) => cause,
        )
        check(
          error instanceof Error &&
            error.message.includes("discovery requires a concrete value") &&
            discover.partition.every((field) => error.message.includes(field)),
          "unfiltered discovery did not report the missing partition fields",
        )
      }
    })
  })
}
