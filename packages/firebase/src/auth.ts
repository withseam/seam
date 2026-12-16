/**
 * Firebase Auth users as a Seam store, through the Identity Toolkit REST API.
 * The password is a secret field: setup writes it, verification checks it by
 * signing in, and it never appears in observations.
 */

import {
  Instant,
  type Filter,
  type StoreRecord,
  type ResourceSpec,
  type SeamValue,
  type StoreAdapter,
} from "@withseam/core"

export interface FirebaseAuthOptions {
  /** e.g. http://127.0.0.1:9099 for the emulator. */
  readonly url: string
  readonly projectId: string
  /** The emulator accepts "owner". */
  readonly token?: string
  /**
   * Any key works with the emulator. On the real service the key, not
   * `projectId`, decides which project a password check reaches: use a key of
   * `projectId`'s project (the connection guard sees only `projectId`).
   */
  readonly apiKey?: string
  /**
   * The count at which a listing is refused (1–500, default 500). The
   * production API caps a query at 500 and reports the returned count, so a
   * listing that reaches the cap may be incomplete.
   */
  readonly listingCap?: number
}

export interface FirebaseAuthStore extends StoreAdapter {
  /** Deletes every user (emulator only). */
  clear(): Promise<void>
}

const MAX_QUERY_USERS = 500

const USERS: ResourceSpec = {
  capabilities: { setup: true, discover: "all" },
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

/** The host and port of a URL, as configured; "" when it has none. */
function endpointOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ""
  }
}

/** A project id goes into request paths and the guard's names, so it must be a plain id. */
function checkId(value: string, what: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(value))
    throw new Error(`[@withseam/firebase] ${what} "${value}" is not a valid id`)
  return value
}

export function firebaseAuthStore(options: FirebaseAuthOptions): FirebaseAuthStore {
  checkId(options.projectId, "projectId")
  const cap = options.listingCap ?? MAX_QUERY_USERS
  if (!Number.isSafeInteger(cap) || cap < 1 || cap > MAX_QUERY_USERS) {
    throw new Error(
      `[@withseam/firebase] listingCap must be an integer from 1 to ${MAX_QUERY_USERS}`,
    )
  }
  const base = `${options.url.replace(/\/$/, "")}/identitytoolkit.googleapis.com/v1`
  const project = `${base}/projects/${options.projectId}`
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${options.token ?? "owner"}`,
  }
  const request = async (operation: string, url: string, body: unknown, admin = true) => {
    try {
      return await fetch(url, {
        method: "POST",
        headers: admin ? headers : { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    } catch {
      // A transport exception can contain the URL or data supplied to fetch.
      throw new Error(`[@withseam/firebase] ${operation} request could not complete`)
    }
  }
  const readJson = async <T>(operation: string, response: Response): Promise<T> => {
    try {
      return (await response.json()) as T
    } catch {
      throw new Error(`[@withseam/firebase] ${operation} returned an invalid JSON response`)
    }
  }
  const post = async <T>(operation: string, url: string, body: unknown): Promise<T> => {
    const response = await request(operation, url, body)
    // Never echo an error body: it can contain an API credential or password.
    if (!response.ok)
      throw new Error(`[@withseam/firebase] ${operation} failed: HTTP ${response.status}`)
    return readJson<T>(operation, response)
  }
  const read = (user: UserInfo): StoreRecord => {
    const timestamp = user?.createdAt
    if (
      typeof user?.localId !== "string" ||
      user.localId.length === 0 ||
      typeof timestamp !== "string" ||
      !/^-?(?:0|[1-9]\d*)$/.test(timestamp) ||
      !Number.isSafeInteger(Number(timestamp)) ||
      [user.email, user.displayName].some(
        (value) => value !== undefined && typeof value !== "string",
      ) ||
      [user.emailVerified, user.disabled].some(
        (value) => value !== undefined && typeof value !== "boolean",
      )
    ) {
      throw new Error("[@withseam/firebase] invalid user record")
    }
    return Object.freeze({
      uid: user.localId,
      email: user.email ?? null,
      displayName: user.displayName ?? null,
      emailVerified: user.emailVerified ?? false,
      disabled: user.disabled ?? false,
      createdAt: Instant.fromEpochMilliseconds(Number(timestamp)),
    })
  }
  // The query must return every user; if it reports more than it returned,
  // verification refuses to continue rather than miss users silently.
  const users = async (): Promise<UserInfo[]> => {
    const listing = await post<{
      userInfo?: UserInfo[]
      recordsCount?: string
    } | null>("list users", `${project}/accounts:query`, { returnUserInfo: true })
    if (
      !listing ||
      (listing.userInfo === undefined && listing.recordsCount !== "0") ||
      (listing.userInfo !== undefined && !Array.isArray(listing.userInfo)) ||
      (listing.recordsCount !== undefined &&
        (typeof listing.recordsCount !== "string" ||
          !/^(?:0|[1-9]\d*)$/.test(listing.recordsCount)))
    ) {
      throw new Error("[@withseam/firebase] incomplete listing of users")
    }
    const { userInfo = [], recordsCount } = listing
    if (userInfo.length >= cap) {
      throw new Error(
        `[@withseam/firebase] the user query returned ${userInfo.length} users, its cap (listingCap ${cap}): the listing may be truncated`,
      )
    }
    if (recordsCount !== undefined && Number(recordsCount) !== userInfo.length) {
      throw new Error(
        `[@withseam/firebase] the user query returned ${userInfo.length} of ${recordsCount} users; refusing an incomplete listing`,
      )
    }
    return userInfo
  }
  const lookup = async (localId: string): Promise<UserInfo | undefined> => {
    const { users: found = [] } = await post<{ users?: UserInfo[] }>(
      "look up user",
      `${project}/accounts:lookup`,
      { localId: [localId] },
    )
    return found.find((u) => u.localId === localId)
  }
  const check = (resource: string) => {
    if (resource !== "users")
      throw new Error(`[@withseam/firebase] unknown resource type "${resource}"`)
  }
  const optionalString = (value: SeamValue | undefined) =>
    typeof value === "string" ? value : undefined

  return {
    resources: { users: USERS },
    target: async () => ({
      kind: "external",
      system: "firebase-auth",
      endpoint: endpointOf(options.url),
      names: [`projects/${options.projectId}`],
      storage: [
        {
          domain: JSON.stringify([
            "firebase-auth",
            endpointOf(options.url),
            new URL(base).pathname,
          ]),
          partition: options.projectId,
        },
      ],
    }),
    async materialize(resource, values) {
      check(resource)
      const created = await post<{ localId?: string } | null>(
        "create user",
        `${project}/accounts`,
        {
          localId: optionalString(values.uid),
          email: optionalString(values.email),
          password: optionalString(values.password),
          displayName: optionalString(values.displayName),
          emailVerified: values.emailVerified === true,
          disabled: values.disabled === true,
        },
      )
      // Read back this one user, not the whole listing, so a listing cap
      // cannot hide the write from setup's receipt.
      if (typeof created?.localId !== "string" || created.localId.length === 0) {
        throw new Error("[@withseam/firebase] the create user response did not identify the user")
      }
      const user = await lookup(created.localId)
      if (!user) throw new Error("[@withseam/firebase] the created user cannot be read back")
      return read(user)
    },
    async discover(resource, _filters: readonly Filter[]) {
      check(resource)
      return (await users()).map(read)
    },
    async checkSecret(resource, location, field, value) {
      check(resource)
      if (field !== "password" || typeof value !== "string") return false
      const user = typeof location.uid === "string" ? await lookup(location.uid) : undefined
      if (!user?.email) return false
      // Sign-in refuses a disabled user, so its password cannot be checked.
      if (user.disabled) {
        throw new Error(`[@withseam/firebase] the password of a disabled user cannot be checked`)
      }
      const response = await request(
        "password check",
        `${base}/accounts:signInWithPassword?key=${encodeURIComponent(options.apiKey ?? "seam")}`,
        { email: user.email, password: value, returnSecureToken: true },
        false,
      )
      if (!response.ok) {
        // Only a wrong password is "no match"; anything else cannot be decided.
        const reason = (
          (await response.json().catch(() => null)) as {
            error?: { message?: string }
          } | null
        )?.error?.message
        if (
          response.status === 400 &&
          typeof reason === "string" &&
          /^(INVALID_PASSWORD|INVALID_LOGIN_CREDENTIALS)(?:$|\s*:)/.test(reason)
        )
          return false
        throw new Error(`[@withseam/firebase] the password check failed: ${response.status}`)
      }
      const signedIn = await readJson<{ localId?: string } | null>("password check", response)
      if (typeof signedIn?.localId !== "string" || !signedIn.localId) {
        throw new Error("[@withseam/firebase] the password check returned no user id")
      }
      return signedIn.localId === location.uid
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
