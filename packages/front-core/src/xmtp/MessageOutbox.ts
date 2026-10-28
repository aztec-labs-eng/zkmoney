/**
 * Signed group and pot messages a member has not received yet. A send that cannot go out (no live
 * client in this tab, a member with no messaging address or not reachable yet, a failed send)
 * waits here per member, and `flush` sends it again once it can. Receivers dedupe on the message,
 * so a repeat is harmless. Entries expire, and past the cap the oldest go first.
 */
import type { AztecPaymentRequestContent } from "@obsidion/sdk"
import type { IStorageAdapter } from "../core/storages/adapter.js"
import type { IXmtpSender } from "./types.js"

export const MESSAGE_OUTBOX_STORAGE_KEY = "@obsidion/xmtp-message-outbox"
export const MAX_OUTBOX = 500
export const OUTBOX_TTL_MS = 14 * 24 * 60 * 60 * 1000

export interface OutboxEntry {
  /** The local entry the message carries (its signature); rows look themselves up by it. */
  ref: string
  recipientTag: string
  content: AztecPaymentRequestContent
  queuedAt: number
}

export interface OutboxRoute {
  /** The live client, or null while this tab has none. */
  sender: IXmtpSender | null
  /** A member's messaging address; null, or a throw, while it does not resolve. */
  resolveAddress(tag: string): Promise<string | null | undefined>
}

export interface OutboxDelivery {
  tag: string
  delivered: boolean
}

const keyOf = (e: Pick<OutboxEntry, "ref" | "recipientTag" | "content">) =>
  `${e.content.kind}|${e.ref}|${e.recipientTag}`

const isReachable = (map: Record<string, boolean>, address: string) =>
  map[address.toLowerCase()] === true || map[address] === true

async function reachableAddress(route: OutboxRoute, tag: string): Promise<string | null> {
  if (!route.sender) return null
  try {
    const address = await route.resolveAddress(tag)
    if (!address) return null
    return isReachable(await route.sender.canMessage([address]), address) ? address : null
  } catch {
    return null
  }
}

async function sendTo(route: OutboxRoute, address: string, content: AztecPaymentRequestContent) {
  try {
    await route.sender!.sendRequest(address, content)
    return true
  } catch {
    return false
  }
}

export class MessageOutbox {
  private chain: Promise<unknown> = Promise.resolve()
  private flushing: Promise<number> | null = null
  private route: OutboxRoute | null = null
  private again = false
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly storage: IStorageAdapter,
    private readonly now: () => number = Date.now,
  ) {}

  /** Fires after every write. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  list(): Promise<OutboxEntry[]> {
    return this.read()
  }

  /** Refs some member is still waiting on. */
  async pendingRefs(): Promise<Set<string>> {
    return new Set((await this.read()).map((e) => e.ref))
  }

  /** Send to each member now; queue it for every member it does not reach. Never throws. */
  async send(
    route: OutboxRoute,
    ref: string,
    tags: string[],
    content: AztecPaymentRequestContent,
  ): Promise<OutboxDelivery[]> {
    const out = await Promise.all(
      tags.map(async (tag) => {
        const address = await reachableAddress(route, tag)
        return { tag, delivered: !!address && (await sendTo(route, address, content)) }
      }),
    )
    const queuedAt = this.now()
    const touched = new Set(out.map((d) => keyOf({ ref, recipientTag: d.tag, content })))
    const add = out
      .filter((d) => !d.delivered)
      .map((d): OutboxEntry => ({ ref, recipientTag: d.tag, content, queuedAt }))
    await this.locked(async () => {
      const rows = await this.read()
      const kept = rows.filter((r) => !touched.has(keyOf(r)))
      if (kept.length !== rows.length || add.length > 0) await this.write([...kept, ...add])
    }).catch(() => undefined)
    return out
  }

  /** Send every queued message whose member can be reached; resolves to how many went out. */
  flush(route: OutboxRoute): Promise<number> {
    this.route = route
    if (!route.sender) return Promise.resolve(0)
    if (this.flushing) {
      this.again = true
      return this.flushing
    }
    this.flushing = (async () => {
      let sent = 0
      do {
        this.again = false
        sent += await this.flushOnce(this.route!)
      } while (this.again)
      return sent
    })()
      .catch(() => 0)
      .finally(() => {
        this.flushing = null
      })
    return this.flushing
  }

  private async flushOnce(route: OutboxRoute): Promise<number> {
    const rows = await this.read()
    const byTag = new Map<string, OutboxEntry[]>()
    for (const row of rows)
      byTag.set(row.recipientTag, [...(byTag.get(row.recipientTag) ?? []), row])
    const sent = new Set<string>()
    for (const [tag, entries] of byTag) {
      const address = await reachableAddress(route, tag)
      if (!address) continue
      for (const entry of entries) {
        if (await sendTo(route, address, entry.content))
          sent.add(`${keyOf(entry)}@${entry.queuedAt}`)
      }
    }
    if (sent.size === 0) return 0
    // A row queued again during the flush carries a newer time and stays.
    await this.locked(async () => {
      const latest = await this.read()
      await this.write(latest.filter((r) => !sent.has(`${keyOf(r)}@${r.queuedAt}`)))
    })
    return sent.size
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => undefined).then(fn)
    this.chain = next
    return next
  }

  private async read(): Promise<OutboxEntry[]> {
    const raw = await this.storage.getItem(MESSAGE_OUTBOX_STORAGE_KEY).catch(() => null)
    if (!raw) return []
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return []
      const cutoff = this.now() - OUTBOX_TTL_MS
      return parsed.filter(
        (r): r is OutboxEntry =>
          !!r &&
          typeof r === "object" &&
          typeof r.ref === "string" &&
          typeof r.recipientTag === "string" &&
          typeof r.content === "object" &&
          r.content !== null &&
          typeof r.queuedAt === "number" &&
          r.queuedAt >= cutoff,
      )
    } catch {
      return []
    }
  }

  private async write(rows: OutboxEntry[]): Promise<void> {
    await this.storage.setItem(MESSAGE_OUTBOX_STORAGE_KEY, JSON.stringify(rows.slice(-MAX_OUTBOX)))
    for (const listener of [...this.listeners]) listener()
  }
}
