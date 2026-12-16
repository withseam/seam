/**
 * MailPit as a Seam store. A message is an event: it verifies only if it
 * arrived during the run and setup did not send it (DESIGN.md §11). The
 * adapter only talks HTTP and maps values; the core decides everything else.
 */

import {
  Instant,
  resourceType,
  type Filter,
  type StoreRecord,
  type ResourceSpec,
  type StoreAdapter,
} from "@withseam/core"

export interface MailpitOptions {
  /** e.g. http://127.0.0.1:8025 */
  readonly url: string
  /** Positive page size when listing (default 500). Every page is read. */
  readonly pageSize?: number
  /**
   * The mailbox capacity MailPit was started with (`--max`, default 500; 0
   * means unlimited).
   * Once the mailbox holds that many messages, older ones may have been
   * pruned, so a read is refused instead of trusted.
   */
  readonly maxMessages?: number
}

export interface MailpitStore extends StoreAdapter {
  /** Deletes every message (for test isolation). */
  clear(): Promise<void>
}

const MESSAGES: ResourceSpec = {
  capabilities: { setup: true, discover: "all" },
  key: ["id"],
  generated: ["id", "messageId", "created"],
  kind: "event",
  occurredAt: "created",
  // MailPit stamps arrival with milliseconds.
  precision: { created: { nanos: 1_000_000n, mode: "truncate" } },
  fields: {
    id: { type: "string", nullable: false },
    messageId: { type: "string", nullable: false },
    from: { type: "string", nullable: false },
    to: { type: "json", nullable: false },
    cc: { type: "json", nullable: false },
    subject: { type: "string", nullable: false },
    text: { type: "string", nullable: false },
    html: { type: "string", nullable: false },
    created: { type: "instant", nullable: false },
  },
}

interface Address {
  readonly Address: string
}
interface Summary {
  readonly ID: string
  readonly Created: string
}
interface MessagePage {
  readonly messages: Summary[]
  readonly messages_count: number
  readonly start: number
  readonly total: number
}
interface Detail {
  readonly ID: string
  readonly MessageID: string
  readonly From: Address
  readonly To: readonly Address[] | null
  readonly Cc: readonly Address[] | null
  readonly Subject: string
  readonly Text: string
  readonly HTML: string
}

/** The host and port of a URL, as configured; "" when it has none. */
function endpointOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ""
  }
}

export function mailpitStore(options: MailpitOptions): MailpitStore {
  const base = options.url.replace(/\/$/, "")
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const response = await fetch(`${base}${path}`, init)
    if (!response.ok)
      throw new Error(`[@withseam/mailpit] ${init?.method ?? "GET"} ${path}: HTTP ${response.status}`)
    return (await response.json()) as T
  }
  const read = async (summary: Summary): Promise<StoreRecord> => {
    const detail = await call<Detail | null>(`/api/v1/message/${encodeURIComponent(summary.ID)}`)
    const addresses = (value: Detail["To"]) =>
      value === null ||
      (Array.isArray(value) && value.every((item) => typeof item?.Address === "string"))
    if (
      detail?.ID !== summary.ID ||
      typeof detail.From?.Address !== "string" ||
      ![detail.MessageID, detail.Subject, detail.Text, detail.HTML].every(
        (value) => typeof value === "string",
      ) ||
      !addresses(detail.To) ||
      !addresses(detail.Cc)
    ) {
      throw new Error(`[@withseam/mailpit] incomplete message detail for ${summary.ID}`)
    }
    return Object.freeze({
      id: detail.ID,
      messageId: detail.MessageID,
      from: detail.From.Address,
      to: Object.freeze((detail.To ?? []).map((a) => a.Address)),
      cc: Object.freeze((detail.Cc ?? []).map((a) => a.Address)),
      subject: detail.Subject,
      text: detail.Text,
      html: detail.HTML,
      created: Instant.parse(summary.Created),
    })
  }
  // Every page is read: a verification that missed a message could pass a
  // complete scope or an absence it should fail.
  const pageSize = options.pageSize ?? 500
  const maxMessages = options.maxMessages ?? 500
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new Error(`[@withseam/mailpit] pageSize must be a positive integer`)
  }
  if (!Number.isSafeInteger(maxMessages) || maxMessages < 0) {
    throw new Error(`[@withseam/mailpit] maxMessages must be 0 (unlimited) or a positive integer`)
  }
  const list = async (): Promise<Summary[]> => {
    const all: Summary[] = []
    const seen = new Set<string>()
    let previousTotal: number | undefined
    for (;;) {
      // MailPit's offset counts messages. A short page advances by what it returned.
      const start = all.length
      const page = await call<MessagePage | null>(
        `/api/v1/messages?limit=${pageSize}&start=${start}`,
      )
      const invalid = (reason: string) =>
        new Error(`[@withseam/mailpit] cannot list messages at offset ${start}: ${reason}`)
      if (
        !page ||
        page.start !== start ||
        !Array.isArray(page.messages) ||
        !Number.isSafeInteger(page.total) ||
        page.total < 0 ||
        page.total !== page.messages_count
      ) {
        throw invalid("invalid offset or mailbox totals")
      }
      const { messages, total } = page
      // A full mailbox may have pruned the message a verification looks for.
      // 0 means unlimited, as MailPit's own --max 0.
      if (maxMessages > 0 && total >= maxMessages) {
        throw new Error(
          `[@withseam/mailpit] the mailbox holds ${total} messages, its capacity (maxMessages ${maxMessages}): older messages may have been pruned; clear it between runs`,
        )
      }
      if (previousTotal !== undefined && total !== previousTotal) {
        throw invalid("the message count changed between pages")
      }
      previousTotal = total
      if (messages.length > pageSize || messages.length > total - start) {
        throw invalid("more messages than the limit or remaining mailbox count")
      }
      if (messages.length === 0 && start < total) {
        throw invalid("an empty page arrived before all messages were listed")
      }
      for (const message of messages) {
        if (typeof message?.ID !== "string" || message.ID === "") {
          throw invalid("missing message ID")
        }
        if (seen.has(message.ID)) throw invalid(`duplicate message ID ${message.ID}`)
        seen.add(message.ID)
        all.push(message)
      }
      if (all.length === total) return all
    }
  }
  const checkResource = (resource: string) => {
    if (resource !== "messages")
      throw new Error(`[@withseam/mailpit] unknown resource type "${resource}"`)
  }

  return {
    resources: { messages: MESSAGES },
    // A mailbox has no name: the guard needs an explicit pattern for it.
    async target() {
      const endpoint = endpointOf(base)
      if (!endpoint) throw new Error("[@withseam/mailpit] a mailbox URL is required")
      const path = new URL(base).pathname
      return {
        kind: "external",
        system: "mailpit",
        endpoint,
        names: [],
        storage: [{ domain: JSON.stringify(["mailpit", endpoint, path]), partition: "messages" }],
      }
    },
    async materialize(resource, values) {
      checkResource(resource)
      // Setup sends a real message; the core records it as created by setup.
      const addresses = (value: unknown) =>
        Array.isArray(value) ? value.map((email) => ({ Email: String(email) })) : []
      const { ID } = await call<{ ID: string }>("/api/v1/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          From: { Email: String(values.from) },
          To: addresses(values.to),
          Cc: addresses(values.cc),
          Subject: values.subject ?? "",
          Text: values.text ?? "",
          HTML: values.html ?? "",
        }),
      })
      const summary = (await list()).find((m) => m.ID === ID)
      if (!summary) throw new Error(`[@withseam/mailpit] the sent message ${ID} is not listed`)
      return read(summary)
    },
    async discover(resource, _filters: readonly Filter[]) {
      checkResource(resource)
      // Every message is listed: MailPit's search language rewrites some
      // addresses, so a pushed-down search could miss a matching message.
      return Promise.all((await list()).map(read))
    },
    async clear() {
      await fetch(`${base}/api/v1/messages`, { method: "DELETE" })
    },
  }
}

/** A MailPit message, as @withseam/mailpit reads and writes it. */
export interface MailpitMessage {
  readonly id: string
  readonly messageId: string
  readonly from: string
  readonly to: readonly string[]
  readonly cc: readonly string[]
  readonly subject: string
  readonly text: string
  readonly html: string
  readonly created: Instant
}

/** Resource types for `defineStore`: `defineStore("mail", mailpitSchema)`. */
export const mailpitSchema = {
  messages: resourceType<MailpitMessage, "id" | "messageId" | "created">(),
}
