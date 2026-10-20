/**
 * Holds pot and group messages this device cannot check yet: a pot or group it has not attached,
 * a member whose signing key has not reached it, or a sender whose tag does not resolve yet. The
 * inbox cursor moves past them and nothing re-sends them, so they wait here and `replay` re-runs
 * them once the local pots or rosters change, or on the mount's timer.
 */
import type { AztecPaymentRequestContent } from "@obsidion/sdk"
import type { IStorageAdapter } from "../core/storages/adapter.js"
import type { RequestReceiverLike } from "./inboxDriver.js"
import type { RequestIgnoreReason, RequestReceiveStatus } from "./requestReceiverTypes.js"

export const PARKED_REQUESTS_STORAGE_KEY = "@obsidion/xmtp-parked-requests"

const PARKABLE: ReadonlySet<RequestIgnoreReason> = new Set<RequestIgnoreReason>([
  "unknown-pot",
  "unknown-group",
  "not-a-group-member",
  "sender-unresolved",
])

export const MAX_PARKED = 200
export const PARKED_TTL_MS = 14 * 24 * 60 * 60 * 1000

interface ParkedRequest {
  content: AztecPaymentRequestContent
  senderXmtpAddresses: string[]
  senderInboxId?: string
  parkedAt: number
}

type ReceiveInput = Parameters<RequestReceiverLike["process"]>[0]

/** Keyed by sender too: a member replaying this wallet's own entry must not evict its own copy. */
const keyOf = (row: Pick<ParkedRequest, "content" | "senderInboxId">) =>
  JSON.stringify([row.senderInboxId ?? null, row.content])

function isParkable(result: RequestReceiveStatus): boolean {
  return result.status === "ignored" && PARKABLE.has(result.reason)
}

export class ParkingRequestReceiver implements RequestReceiverLike {
  private chain: Promise<unknown> = Promise.resolve()
  private replaying: Promise<number> | null = null
  private again = false

  constructor(
    private readonly inner: RequestReceiverLike,
    private readonly storage: IStorageAdapter,
    private readonly now: () => number = Date.now,
  ) {}

  async process(input: ReceiveInput): Promise<RequestReceiveStatus> {
    const result = await this.inner.process(input)
    if (isParkable(result)) await this.park(input).catch(() => undefined)
    return result
  }

  /** Re-runs every parked message; those still uncheckable stay. Resolves to how many landed. */
  replay(): Promise<number> {
    if (this.replaying) {
      this.again = true
      return this.replaying
    }
    this.replaying = (async () => {
      let landed = 0
      do {
        this.again = false
        landed += await this.replayOnce()
      } while (this.again)
      return landed
    })().finally(() => {
      this.replaying = null
    })
    return this.replaying
  }

  private async replayOnce(): Promise<number> {
    const parked = await this.read()
    if (parked.length === 0) return 0
    const settled = new Set<string>()
    let landed = 0
    for (const row of parked) {
      const result = await this.inner
        .process({
          content: row.content,
          senderXmtpAddresses: row.senderXmtpAddresses,
          ...(row.senderInboxId ? { senderInboxId: row.senderInboxId } : {}),
        })
        .catch((): RequestReceiveStatus => ({ status: "deferred", reason: "store-write-failure" }))
      if (isParkable(result) || result.status === "deferred") continue
      settled.add(keyOf(row))
      if (result.status === "accepted") landed++
    }
    if (settled.size > 0) {
      await this.locked(async () => {
        await this.write((await this.read()).filter((r) => !settled.has(keyOf(r))))
      })
    }
    return landed
  }

  private park(input: ReceiveInput): Promise<void> {
    return this.locked(async () => {
      const key = keyOf(input)
      const rows = (await this.read()).filter((r) => keyOf(r) !== key)
      rows.push({
        content: input.content,
        senderXmtpAddresses: [...input.senderXmtpAddresses],
        ...(input.senderInboxId ? { senderInboxId: input.senderInboxId } : {}),
        parkedAt: this.now(),
      })
      await this.write(rows.slice(-MAX_PARKED))
    })
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => undefined).then(fn)
    this.chain = next
    return next
  }

  private async read(): Promise<ParkedRequest[]> {
    const raw = await this.storage.getItem(PARKED_REQUESTS_STORAGE_KEY).catch(() => null)
    if (!raw) return []
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return []
      const cutoff = this.now() - PARKED_TTL_MS
      return parsed.filter(
        (r): r is ParkedRequest =>
          !!r &&
          typeof r === "object" &&
          typeof r.content === "object" &&
          r.content !== null &&
          Array.isArray(r.senderXmtpAddresses) &&
          (r.senderInboxId === undefined || typeof r.senderInboxId === "string") &&
          typeof r.parkedAt === "number" &&
          r.parkedAt >= cutoff,
      )
    } catch {
      return []
    }
  }

  private write(rows: ParkedRequest[]): Promise<void> {
    return this.storage.setItem(PARKED_REQUESTS_STORAGE_KEY, JSON.stringify(rows))
  }
}
