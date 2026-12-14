/**
 * Firebase Auth users as a Seam store, through the Identity Toolkit REST API.
 * The password is a secret field: setup writes it, verification checks it by
 * signing in, and it never appears in observations.
 */

import {
  Instant,
  type Filter,
  type Record_,
  type ResourceSpec,
  type SeamValue,
  type StoreAdapter,
} from "seam-core"

export interface FirebaseAuthOptions {
  /** e.g. http://127.0.0.1:9099 for the emulator. */
  readonly url: string
  readonly projectId: string
  /** The emulator accepts "owner". */
  readonly token?: string
  /** Any key works with the emulator. */
  readonly apiKey?: string
}

export interface FirebaseAuthStore extends StoreAdapter {
  /** Deletes every user (emulator only). */
  clear(): Promise<void>
}

const USERS: ResourceSpec = {
  key: ["uid"],
  generated: ["uid", "emailVerified", "disabled", "createdAt"],
  secrets: ["password"],
  precision: { createdAt: { nanos: 1_000_000n, mode: "truncate" } },
  fields: {
    uid: { type: "string", nullable: false },
    email: { type: "string", nullable: true },
    displayName: { type: "string", nullable: true },
    emailVerified: { type: "boolean", nullable: false },
    disabled: { type: "boolean", nullable: false },
    createdAt: { type: "instant", nullable: false },
    password: { type: "string", nullable: true },
  },
}

interface UserInfo {
  readonly localId: string
  readonly email?: string
  readonly displayName?: string
  readonly emailVerified?: boolean
  readonly disabled?: boolean
  readonly createdAt: string
}

export function firebaseAuthStore(options: FirebaseAuthOptions): FirebaseAuthStore {
  const base = `${options.url.replace(/\/$/, "")}/identitytoolkit.googleapis.com/v1`
  const project = `${base}/projects/${options.projectId}`
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${options.token ?? "owner"}`,
  }
  const post = async <T>(url: string, body: unknown): Promise<T> => {
    const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) })
    if (!response.ok)
      throw new Error(
        `[seam-firebase] POST ${url}: HTTP ${response.status} ${await response.text()}`,
      )
    return (await response.json()) as T
  }
  const read = (user: UserInfo): Record_ =>
    Object.freeze({
      uid: user.localId,
      email: user.email ?? null,
      displayName: user.displayName ?? null,
      emailVerified: user.emailVerified ?? false,
      disabled: user.disabled ?? false,
      createdAt: Instant.fromEpochMilliseconds(Number(user.createdAt)),
    })
  // The query must return every user; if it reports more than it returned,
  // verification refuses to continue rather than miss users silently.
  const users = async (): Promise<UserInfo[]> => {
    const { userInfo = [], recordsCount } = await post<{
      userInfo?: UserInfo[]
      recordsCount?: string
    }>(`${project}/accounts:query`, { returnUserInfo: true })
    if (recordsCount !== undefined && Number(recordsCount) !== userInfo.length) {
      throw new Error(
        `[seam-firebase] the user query returned ${userInfo.length} of ${recordsCount} users; refusing an incomplete listing`,
      )
    }
    return userInfo
  }
  const check = (resource: string) => {
    if (resource !== "users") throw new Error(`[seam-firebase] unknown resource type "${resource}"`)
  }
  const optionalString = (value: SeamValue | undefined) =>
    typeof value === "string" ? value : undefined

  return {
    resources: { users: USERS },
    async materialize(resource, values) {
      check(resource)
      const { localId } = await post<{ localId: string }>(`${project}/accounts`, {
        localId: optionalString(values.uid),
        email: optionalString(values.email),
        password: optionalString(values.password),
        displayName: optionalString(values.displayName),
        emailVerified: values.emailVerified === true,
        disabled: values.disabled === true,
      })
      const user = (await users()).find((u) => u.localId === localId)
      if (!user) throw new Error(`[seam-firebase] the created user ${localId} is not listed`)
      return read(user)
    },
    async discover(resource, _filters: readonly Filter[]) {
      check(resource)
      return (await users()).map(read)
    },
    async checkSecret(resource, location, field, value) {
      check(resource)
      if (field !== "password" || typeof value !== "string") return false
      const user = (await users()).find((u) => u.localId === location.uid)
      if (!user?.email) return false
      const response = await fetch(
        `${base}/accounts:signInWithPassword?key=${encodeURIComponent(options.apiKey ?? "seam")}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: user.email, password: value, returnSecureToken: true }),
        },
      )
      if (!response.ok) return false
      return ((await response.json()) as { localId?: string }).localId === location.uid
    },
    async clear() {
      await fetch(
        `${options.url.replace(/\/$/, "")}/emulator/v1/projects/${options.projectId}/accounts`,
        {
          method: "DELETE",
        },
      )
    },
  }
}
