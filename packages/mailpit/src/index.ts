/**
 * MailPit as a Seam store. A message is an event: it verifies only if it
 * arrived during the run and setup did not send it (DESIGN.md §11). The
 * adapter only talks HTTP and maps values; the core decides everything else.
 */

import { Instant, type Filter, type Record_, type ResourceSpec, type StoreAdapter } from "seam-core"

export interface MailpitOptions {
  /** e.g. http://127.0.0.1:8025 */
  readonly url: string
  /** Messages per page when listing (default 500). Every page is read. */
  readonly pageSize?: number
}

export interface MailpitStore extends StoreAdapter {
  /** Deletes every message (for test isolation). */
  clear(): Promise<void>
}

const MESSAGES: ResourceSpec = {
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

export function mailpitStore(options: MailpitOptions): MailpitStore {
  const base = options.url.replace(/\/$/, "")
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const response = await fetch(`${base}${path}`, init)
    if (!response.ok)
      throw new Error(`[seam-mailpit] ${init?.method ?? "GET"} ${path}: HTTP ${response.status}`)
    return (await response.json()) as T
  }
  const read = async (summary: Summary): Promise<Record_> => {
    const detail = await call<Detail>(`/api/v1/message/${encodeURIComponent(summary.ID)}`)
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
  const list = async (query?: string): Promise<Summary[]> => {
    const all: Summary[] = []
    for (let start = 0; ; start += pageSize) {
      const page = `limit=${pageSize}&start=${start}`
      const path = query
        ? `/api/v1/search?${page}&query=${encodeURIComponent(query)}`
        : `/api/v1/messages?${page}`
      const { messages, messages_count: total } = await call<{
        messages: Summary[]
        messages_count: number
      }>(path)
      all.push(...messages)
      if (messages.length === 0 || all.length >= total) return all
    }
  }
  const checkResource = (resource: string) => {
    if (resource !== "messages")
      throw new Error(`[seam-mailpit] unknown resource type "${resource}"`)
  }

  return {
    resources: { messages: MESSAGES },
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
      if (!summary) throw new Error(`[seam-mailpit] the sent message ${ID} is not listed`)
      return read(summary)
    },
    async discover(resource, filters: readonly Filter[]) {
      checkResource(resource)
      // A search narrows by sender when every filter names one; otherwise all
      // messages are listed. Either way the core checks every field.
      const senders = filters.map((f) => (typeof f.from === "string" ? f.from : undefined))
      const summaries =
        filters.length > 0 && senders.every((s) => s !== undefined)
          ? (await Promise.all([...new Set(senders)].map((s) => list(`from:${s}`)))).flat()
          : await list()
      const unique = [...new Map(summaries.map((s) => [s.ID, s])).values()]
      return Promise.all(unique.map(read))
    },
    async clear() {
      await fetch(`${base}/api/v1/messages`, { method: "DELETE" })
    },
  }
}
