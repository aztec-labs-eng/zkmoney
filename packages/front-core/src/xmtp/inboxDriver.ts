import { bestEffort, bestEffortSync, WalletError } from "@obsidion/core/errors"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"

import type { XmtpCursorMap, XmtpCursors } from "../engine/messaging/xmtpCursors"
import { within } from "../engine/runtime/runtime"
import type { RequestReceiveStatus } from "./requestReceiverTypes"
import type { InboxConversation, InboxMessage, XmtpClientManagerLike } from "./types"

export interface RequestReceiverLike {
  process(input: {
    content: AztecPaymentRequestContent
    senderXmtpAddresses: string[]
    sentAt: number
  }): Promise<RequestReceiveStatus>
}

const REQUEST_BUDGET_PER_CYCLE = 10

const MAX_DIRTY_DRAIN_BATCH = 20

const CONSUMER_DEADLINE_MS = 5 * 60_000

const PAYMENT_REQUEST_TYPE_ID = "obsidion.xyz/payment-request:1.0"

export interface CurrentAccountInfo {
  tag: string
  l2Address: string
  rollupId: string
}

interface DriverLogger {
  log: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
}

export interface XmtpInboxReceiverDriverOptions {
  xmtp: XmtpClientManagerLike
  requestReceiver?: RequestReceiverLike
  currentAccount: () => Promise<CurrentAccountInfo | null>
  cursors: XmtpCursors
  logger?: DriverLogger
  requestBudgetPerCycle?: number
  debug?: boolean
}

export class XmtpInboxReceiverDriver {
  private readonly requestBudgetPerCycle: number
  private readonly debugEnabled: boolean
  private running = false
  private currentRun: Promise<void> | null = null
  private state: XmtpCursorMap = { installationId: null, cursors: {} }
  private loading: Promise<boolean> | null = null
  private historyReplayPending = false

  private readonly dirtyIds = new Set<string>()
  private pendingDrain = false
  private liveRequestBudget: number

  private readonly topicToId = new Map<string, string>()

  constructor(private readonly opts: XmtpInboxReceiverDriverOptions) {
    this.requestBudgetPerCycle = opts.requestBudgetPerCycle ?? REQUEST_BUDGET_PER_CYCLE
    this.debugEnabled = opts.debug ?? false
    this.liveRequestBudget = this.requestBudgetPerCycle
  }

  async pollOnce(): Promise<void> {
    if (this.running) return this.currentRun ?? undefined
    return this.startRun("pollOnce", async () => {
      this.liveRequestBudget = this.requestBudgetPerCycle
      await this.runCycle()
    })
  }

  async pollNow(): Promise<void> {
    if (this.currentRun) await this.currentRun
    await this.pollOnce()
  }

  requestHistoryReplay(): void {
    this.historyReplayPending = true
  }

  async probeOnce(): Promise<void> {
    if (this.running) return this.currentRun ?? undefined
    return this.startRun("probeOnce", async () => {
      this.liveRequestBudget = this.requestBudgetPerCycle
      await this.runProbe()
    })
  }

  private async runProbe(): Promise<void> {
    if (!this.opts.xmtp.isReady() || !(await this.loadCursors())) return
    await bestEffort("messaging.failed", this.opts.xmtp.syncAllConversations())
    await this.runCycle(true)
  }

  markDirty(conversationId: string): void {
    this.dirtyIds.add(conversationId)
    void this.drainDirty()
  }

  private startRun(label: string, body: () => Promise<void>): Promise<void> {
    this.running = true
    const run = (async () => {
      await bestEffort(
        "messaging.failed",
        within(
          body().catch((error: unknown) => {
            throw new WalletError("messaging.failed", label, { cause: error })
          }),
          label,
          { ms: CONSUMER_DEADLINE_MS },
        ),
      )
      this.currentRun = null
      this.running = false
      if (this.pendingDrain) {
        this.pendingDrain = false
        void this.drainDirty()
      }
    })()
    this.currentRun = run
    return run
  }

  private async drainDirty(): Promise<void> {
    if (this.running) {
      this.pendingDrain = true
      return
    }
    await this.startRun("drainDirty", () => this.runDirtyCycle())
  }

  async stream(signal: AbortSignal): Promise<void> {
    await this.refreshTopicMap()
    let closed = false
    let ended = () => {}
    const cancel = await this.opts.xmtp
      .subscribeAllMessages(
        (msg) => void this.onStreamMessage(msg),
        () => {
          closed = true
          ended()
        },
      )
      .catch((error: unknown) => {
        throw new WalletError("messaging.failed", "stream", { cause: error })
      })
    await new Promise<void>((resolve) => {
      ended = resolve
      if (closed || signal.aborted) return resolve()
      signal.addEventListener("abort", () => resolve(), { once: true })
    })
    if (!closed) bestEffortSync("messaging.failed", cancel, undefined)
  }

  private async onStreamMessage(msg: InboxMessage): Promise<void> {
    const topic = msg.topic
    if (!topic) return
    let id = this.topicToId.get(topic)
    if (!id) {
      await this.refreshTopicMap()
      id = this.topicToId.get(topic)
    }
    if (id) this.markDirty(id)
  }

  private async refreshTopicMap(): Promise<void> {
    const convs = await bestEffort("messaging.failed", this.opts.xmtp.listConversations())
    if (!convs) return
    this.topicToId.clear()
    for (const c of convs) {
      if (c.topic) this.topicToId.set(c.topic, c.id)
    }
  }

  private async runCycle(local = false): Promise<void> {
    if (!(await this.loadCursors())) return

    const currentAccount = await this.opts.currentAccount()
    if (!currentAccount) {
      this.debug("cycle skipped — currentAccount returned null")
      return
    }

    if (!this.opts.xmtp.isReady()) {
      this.debug("cycle skipped — xmtp not ready")
      return
    }

    const liveInstallationId = this.opts.xmtp.installationId
    const installationChanged =
      !!liveInstallationId && this.state.installationId !== liveInstallationId
    if (installationChanged || this.historyReplayPending) {
      this.debug("resetting cursor map", {
        was: this.state.installationId,
        now: liveInstallationId,
        historyReplay: this.historyReplayPending,
      })
      this.historyReplayPending = false
      this.state = {
        installationId: liveInstallationId || this.state.installationId,
        cursors: {},
      }
    }

    this.debug("cycle start", {
      tag: currentAccount.tag,
      l2Address: shortenId(currentAccount.l2Address),
      installationId: shortenId(liveInstallationId),
    })

    const allConversations = await bestEffort(
      "messaging.failed",
      this.opts.xmtp.listConversations(),
    )
    if (!allConversations) return
    this.debug("listConversations", { total: allConversations.length })

    const { consented, deniedCount } = await this.filterConsentedDebug(allConversations)
    this.debug("filterConsented", {
      eligible: consented.length,
      denied: deniedCount,
    })
    if (consented.length === 0) {
      await this.persist()
      return
    }

    const startIdx = this.findResumeIndex(consented)
    const ordered: InboxConversation[] = [
      ...consented.slice(startIdx),
      ...consented.slice(0, startIdx),
    ]

    const { exhaustedConvId } = await this.drainConversations(ordered, local)

    this.state.resumeConversationId = exhaustedConvId
    await this.persist()
    this.debug("cycle end", {
      resumeConversationId: exhaustedConvId ?? null,
    })
  }

  private async drainConversations(
    conversations: InboxConversation[],
    local = false,
  ): Promise<{ exhaustedConvId?: string }> {
    let exhaustedConvId: string | undefined
    for (const conv of conversations) {
      const result = await this.processConversation(conv, this.liveRequestBudget, local)
      this.liveRequestBudget = result.requestBudgetRemaining
      if (result.exhaustedMidConversation) {
        exhaustedConvId = conv.id
        break
      }
    }
    return { exhaustedConvId }
  }

  private async runDirtyCycle(): Promise<void> {
    if (!(await this.loadCursors())) return
    const currentAccount = await this.opts.currentAccount()
    if (!currentAccount) return
    if (!this.opts.xmtp.isReady()) return

    const allIds = [...this.dirtyIds]
    this.dirtyIds.clear()
    if (allIds.length === 0) return
    const ids = allIds.slice(0, MAX_DIRTY_DRAIN_BATCH)
    for (const id of allIds.slice(MAX_DIRTY_DRAIN_BATCH)) this.dirtyIds.add(id)

    const resolved: InboxConversation[] = []
    for (const id of ids) {
      const conv = await bestEffort(
        "messaging.failed",
        this.opts.xmtp.findConversation(id).catch((error: unknown) => {
          throw new WalletError("messaging.failed", id, { cause: error })
        }),
      )
      if (conv) resolved.push(conv)
    }
    if (resolved.length === 0) return

    const batch = await this.consentOrdered(resolved)
    if (batch.length === 0) return

    const { exhaustedConvId } = await this.drainConversations(batch)

    if (exhaustedConvId) {
      const idx = batch.findIndex((c) => c.id === exhaustedConvId)
      if (idx >= 0) for (const conv of batch.slice(idx)) this.dirtyIds.add(conv.id)
    } else if (this.dirtyIds.size > 0 && this.liveRequestBudget > 0) {
      this.pendingDrain = true
    }

    await this.persist()
  }

  private async consentOrdered(conversations: InboxConversation[]): Promise<InboxConversation[]> {
    const allowed: InboxConversation[] = []
    const unknown: InboxConversation[] = []
    for (const c of conversations) {
      if (typeof c.consentState !== "function") {
        unknown.push(c)
        continue
      }
      const state = await bestEffort("messaging.failed", (async () => c.consentState?.())())
      if (state === "denied") continue
      if (state === "allowed") allowed.push(c)
      else unknown.push(c)
    }
    return [...allowed, ...unknown]
  }

  private async filterConsentedDebug(
    conversations: InboxConversation[],
  ): Promise<{ consented: InboxConversation[]; deniedCount: number }> {
    const consented: InboxConversation[] = []
    let deniedCount = 0
    for (const c of conversations) {
      if (typeof c.consentState !== "function") {
        consented.push(c)
        continue
      }
      const state = await bestEffort("messaging.failed", (async () => c.consentState?.())())
      if (state === "denied") {
        deniedCount += 1
      } else {
        consented.push(c)
      }
    }
    return { consented, deniedCount }
  }

  private findResumeIndex(consented: InboxConversation[]): number {
    if (!this.state.resumeConversationId) return 0
    const idx = consented.findIndex((c) => c.id === this.state.resumeConversationId)
    return idx >= 0 ? idx : 0
  }

  private async processConversation(
    conv: InboxConversation,
    requestBudget: number,
    local = false,
  ): Promise<{
    requestBudgetRemaining: number
    exhaustedMidConversation: boolean
  }> {
    const convId = conv.id
    const cursor = this.state.cursors[convId] ?? 0n

    const messages = await bestEffort(
      "messaging.failed",
      (local
        ? this.opts.xmtp.messagesAfterLocal(conv, cursor)
        : this.opts.xmtp.messagesAfter(conv, cursor)
      ).catch((error: unknown) => {
        throw new WalletError("messaging.failed", convId, { cause: error })
      }),
    )
    if (!messages) {
      return {
        requestBudgetRemaining: requestBudget,
        exhaustedMidConversation: false,
      }
    }

    messages.sort((a, b) => {
      const an = toNs(a.sentNs)
      const bn = toNs(b.sentNs)
      if (an !== bn) return an < bn ? -1 : 1
      return a.id.localeCompare(b.id)
    })

    this.debug("conv messages", {
      convId: shortenId(convId),
      cursorBefore: cursor,
      messages: messages.length,
      contentTypeIds: messages.map((m) => m.contentTypeId),
    })

    const seen = new Set<string>()
    let advancedTo = cursor
    let requestBudgetRemaining = requestBudget

    for (const msg of messages) {
      const sentNs = toNs(msg.sentNs)
      const dedupKey = `${sentNs}:${msg.id}`
      if (seen.has(dedupKey)) continue
      seen.add(dedupKey)

      if (msg.contentTypeId === PAYMENT_REQUEST_TYPE_ID) {
        if (!this.opts.requestReceiver) {
          this.info("payment-request received but no receiver is wired", {
            convId: shortenId(convId),
            msgId: shortenId(msg.id),
          })
          advancedTo = sentNs
          continue
        }

        if (requestBudgetRemaining === 0) {
          this.state.cursors[convId] = advancedTo
          return {
            requestBudgetRemaining: 0,
            exhaustedMidConversation: true,
          }
        }

        const requestContent = bestEffortSync<AztecPaymentRequestContent | null>(
          "messaging.failed",
          () => {
            try {
              return msg.content() as AztecPaymentRequestContent
            } catch (error) {
              throw new WalletError("messaging.failed", msg.id, { cause: error })
            }
          },
          null,
        )
        if (requestContent === null) {
          advancedTo = sentNs
          continue
        }
        if (!requestContent?.kind) {
          this.warn("undecodable payment-request content; skipping", { convId, msgId: msg.id })
          advancedTo = sentNs
          continue
        }

        requestBudgetRemaining -= 1

        const requestSenders = await bestEffort(
          "messaging.failed",
          this.opts.xmtp.getDmPeerAddresses(conv).catch((error: unknown) => {
            throw new WalletError("messaging.failed", msg.id, { cause: error })
          }),
        )
        if (!requestSenders) {
          this.state.cursors[convId] = advancedTo
          return { requestBudgetRemaining, exhaustedMidConversation: false }
        }

        const requestResult = await bestEffort(
          "messaging.failed",
          this.opts.requestReceiver
            .process({
              content: requestContent,
              senderXmtpAddresses: requestSenders,
              sentAt: Number(sentNs / 1_000_000n),
            })
            .catch((error: unknown) => {
              throw new WalletError("messaging.failed", msg.id, { cause: error })
            }),
        )
        if (!requestResult) {
          this.state.cursors[convId] = advancedTo
          return { requestBudgetRemaining, exhaustedMidConversation: false }
        }

        this.debug("payment-request result", {
          convId: shortenId(convId),
          msgId: shortenId(msg.id),
          status: requestResult.status,
        })

        if (requestResult.status === "deferred") {
          this.state.cursors[convId] = advancedTo
          return { requestBudgetRemaining, exhaustedMidConversation: false }
        }

        advancedTo = sentNs
        continue
      }

      advancedTo = sentNs
    }

    this.state.cursors[convId] = advancedTo
    this.debug("conv done", {
      convId: shortenId(convId),
      cursorAfter: advancedTo,
      requestBudgetRemaining,
    })
    return { requestBudgetRemaining, exhaustedMidConversation: false }
  }

  loadCursors(): Promise<boolean> {
    return (this.loading ??= bestEffort("storage.unavailable", this.opts.cursors.load()).then(
      (state) => {
        if (!state) return false
        this.state = state
        return true
      },
    ))
  }

  private async persist(): Promise<void> {
    await bestEffort("storage.unavailable", this.opts.cursors.save(this.state))
  }

  private warn(...args: unknown[]): void {
    ;(this.opts.logger ?? console).warn("[XmtpInboxReceiverDriver]", ...args)
  }

  private info(...args: unknown[]): void {
    ;(this.opts.logger ?? console).log("[XmtpInboxReceiverDriver]", ...args)
  }

  private debug(...args: unknown[]): void {
    if (!this.debugEnabled) return
    ;(this.opts.logger ?? console).log("[XmtpInboxReceiverDriver]", ...args)
  }
}

function toNs(v: number | bigint): bigint {
  return typeof v === "bigint" ? v : BigInt(v)
}

function shortenId(id: string | null | undefined): string | null {
  if (!id) return null
  return id.length > 8 ? `${id.slice(0, 8)}…` : id
}
