/**
 * XmtpInboxReceiverDriver — foreground-only polling loop that walks all
 * consented XMTP conversations every 5s and dispatches new
 * AztecSendTransfer messages to TransferReceiver.
 *
 * Why this exists: useXmtpConversation only processes the currently-open
 * DM. A user who never opens the chat with a contact who paid them never
 * sees the receive land in TransactionStore at all. This driver runs
 * independently of any tab / hook so verified incoming transfers are
 * ingested for every consented conversation, on a single 5s cadence,
 * while the app is foregrounded.
 *
 * Lifecycle is owned by the wiring (app/_layout.tsx):
 *   - `start()` after PXE + XMTP are both ready (idempotent)
 *   - `stop()` on AppState "background"
 *   - `start()` on AppState "active"
 *   - `inactive` transitions are intentionally ignored
 *
 * The driver does NOT touch XmtpClientManager.startStreams / stopStreams —
 * those no-op placeholders belong to a future XMTP-streaming workstream
 * unrelated to the receiver loop.
 *
 * Correctness invariants:
 *   - Cursor map is bound to the live xmtpInstallationId. On mismatch
 *     (backup-restore rotates the installation), all per-conversation
 *     cursors reset; the in-lock txHash idempotency at the store layer
 *     defends against duplicate rows on the reprocess.
 *   - Cursor advances on accepted | rejected | duplicate. On deferred
 *     (or a per-message throw), the cursor stays unmoved and the
 *     message is re-presented on the next cycle.
 *   - Verifier-call budget is global per pollOnce (50); when exhausted,
 *     the next cycle resumes from `resumeConversationId` so under
 *     sustained backlog every conversation is eventually visited.
 *   - All persistence happens in one AsyncStorage write at end of cycle.
 *     A mid-cycle crash drops the in-memory advances; reprocessed rows
 *     hit the store-layer idempotency.
 */

import type { Conversation, DecodedMessage } from "@xmtp/react-native-sdk"

import {
  type ConnectBackStatus,
  type IStorageAdapter,
  type PendingReceiveHintStore,
  type ReceiveInput,
  type ReceiveStatus,
} from "@obsidion/front-core"

/**
 * Structural surface the driver consumes from `TransferReceiver`. Using a
 * tiny structural type (rather than the class) keeps tests trivial — a
 * hand-rolled fake `{ processMessage: async (...) => ... }` satisfies it,
 * and the real `TransferReceiver` instance also satisfies it because the
 * method signature matches.
 */
export interface TransferReceiverLike {
  processMessage(input: ReceiveInput): Promise<ReceiveStatus>
}

/**
 * Structural surface the driver consumes from `ConnectBackReceiver`. Same
 * reasoning as `TransferReceiverLike` — a hand-rolled fake satisfies it and
 * the real receiver does too because the method signature matches.
 */
export interface ConnectBackReceiverLike {
  process(input: {
    uuid: string
    senderXmtpAddress: string | null
    ownXmtpAddress?: string | null
  }): Promise<ConnectBackStatus>
}

/**
 * Structural surface from `XmtpClientManager`. Same reasoning as
 * `TransferReceiverLike` — keeps tests trivial; the real manager
 * satisfies it because the methods/accessor exist.
 */
export interface XmtpClientManagerLike {
  isReady(): boolean
  readonly installationId: string | null
  listConversations(): Promise<Conversation<any>[]>
  messagesAfter(
    conversation: Conversation<any>,
    sentNs: number,
    limit?: number,
  ): Promise<DecodedMessage<any>[]>
  /**
   * Resolve the authenticated DM peer's XMTP (Ethereum-format) address. Async,
   * may return null when the peer isn't resolvable. Used by the connect-back
   * dispatch branch to attribute the inbound handshake to a sender.
   */
  getDmPeerAddress(conversation: Conversation<any>): Promise<string | null>
}
import { type AztecSendTransferContent } from "@obsidion/sdk"

const POLL_INTERVAL_MS = 5_000
const VERIFIER_BUDGET_PER_CYCLE = 50
// Separate, smaller per-cycle cap for connect-back handshakes so a burst of
// them can never starve the transfer verifier budget (and vice versa).
// Connect-backs are cheap (a local lookup + at most one gateway call + one
// connect delete) and rare, so a small cap is plenty.
const CONNECT_BACK_BUDGET_PER_CYCLE = 10
const CURSOR_STORAGE_KEY = "@obsidion/xmtp-inbox-driver/cursors/v1"

// Hardcoded to match the string the XMTP RN SDK puts on
// `DecodedMessage.contentTypeId`. Matches the precedent in
// useXmtpConversation.ts. Bumping the codec version requires updating
// this string in both places.
const AZTEC_SEND_TRANSFER_TYPE_ID = "obsidion.xyz/aztec-send-transfer:1.1"
// Connect-back handshake content type (plan Unit 2/9). Mirrors the codec id
// `ConnectBackContentTypeId` from `@obsidion/sdk`; hardcoded here for the same
// reason as the transfer type id above (the RN SDK stamps a plain string).
const CONNECT_BACK_TYPE_ID = "obsidion.xyz/connect-back:1.0"

export interface CurrentAccountInfo {
  tag: string
  l2Address: string
  rollupId: string
}

interface DriverLogger {
  log: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
}

interface CursorMap {
  installationId: string | null
  cursors: Record<string, number> // conversationId -> lastSentNs
  resumeConversationId?: string
}

export interface XmtpInboxReceiverDriverOptions {
  xmtp: XmtpClientManagerLike
  receiver: TransferReceiverLike
  /**
   * Sharer-side connect-back handler. Optional — when omitted, connect-back
   * messages are treated like any other non-transfer content (cursor advances,
   * no processing). The mobile mount always supplies it.
   */
  connectBackReceiver?: ConnectBackReceiverLike
  /**
   * This device's own XMTP (Ethereum-format) address, used to ignore
   * self-sent connect-backs. Optional; the receiver degrades gracefully when
   * absent.
   */
  ownXmtpAddress?: string | null
  /**
   * Resolves the current Aztec account context for receiver.processMessage.
   * Returns null when no account is available (locked / mid-switch); the
   * driver defers the cycle in that case.
   */
  currentAccount: () => Promise<CurrentAccountInfo | null>
  asyncStorage: IStorageAdapter
  hintStore?: Pick<PendingReceiveHintStore, "upsertHint">
  logger?: DriverLogger
  /** Override for tests; defaults to POLL_INTERVAL_MS. */
  pollIntervalMs?: number
  /** Override for tests; defaults to VERIFIER_BUDGET_PER_CYCLE. */
  verifierBudgetPerCycle?: number
  /** Override for tests; defaults to CONNECT_BACK_BUDGET_PER_CYCLE. */
  connectBackBudgetPerCycle?: number
  /**
   * Verbose per-cycle logging for development. When true, the driver
   * emits a structured trace of every cycle: current account, conversation
   * counts, consent filter outcomes, per-conversation message counts +
   * content type IDs, and per-transfer receiver results. Off in production.
   */
  debug?: boolean
}

export class XmtpInboxReceiverDriver {
  private static instance: XmtpInboxReceiverDriver | null = null

  /**
   * Process-wide singleton. The wiring constructs exactly once after PXE +
   * XMTP are ready. Subsequent calls return the existing instance — useful
   * for hot-reload scenarios where the layout effect may re-run.
   */
  static getOrCreate(opts: XmtpInboxReceiverDriverOptions): XmtpInboxReceiverDriver {
    if (!XmtpInboxReceiverDriver.instance) {
      XmtpInboxReceiverDriver.instance = new XmtpInboxReceiverDriver(opts)
    }
    return XmtpInboxReceiverDriver.instance
  }

  /** Test-only escape hatch. */
  static resetInstance(): void {
    XmtpInboxReceiverDriver.instance?.stop()
    XmtpInboxReceiverDriver.instance = null
  }

  private readonly pollIntervalMs: number
  private readonly verifierBudgetPerCycle: number
  private readonly connectBackBudgetPerCycle: number
  private readonly debugEnabled: boolean
  private intervalHandle: ReturnType<typeof setInterval> | null = null
  private running = false
  private currentRun: Promise<void> | null = null
  private state: CursorMap = { installationId: null, cursors: {} }
  private loaded = false

  constructor(private readonly opts: XmtpInboxReceiverDriverOptions) {
    this.pollIntervalMs = opts.pollIntervalMs ?? POLL_INTERVAL_MS
    this.verifierBudgetPerCycle = opts.verifierBudgetPerCycle ?? VERIFIER_BUDGET_PER_CYCLE
    this.connectBackBudgetPerCycle =
      opts.connectBackBudgetPerCycle ?? CONNECT_BACK_BUDGET_PER_CYCLE
    this.debugEnabled = opts.debug ?? false
  }

  /**
   * Start the polling loop. Idempotent — calling on an already-started
   * driver is a no-op. Fires `pollOnce()` immediately so foreground
   * transitions feel responsive, then re-runs every `pollIntervalMs`.
   */
  async start(): Promise<void> {
    if (this.intervalHandle) return
    await this.loadIfNeeded()
    // Fire immediately; subsequent ticks are interval-driven.
    void this.pollOnce()
    this.intervalHandle = setInterval(() => {
      void this.pollOnce()
    }, this.pollIntervalMs)
  }

  /**
   * Stop the polling loop. An in-flight `pollOnce()` finishes its current
   * iteration and exits at the next await boundary.
   */
  stop(): void {
    if (this.intervalHandle !== null) {
      clearInterval(this.intervalHandle)
      this.intervalHandle = null
    }
  }

  /**
   * Run one cycle. Public for tests; the timer calls it internally too.
   * Re-entrant calls coalesce into the in-flight cycle — a concurrent caller
   * gets back the running cycle's promise rather than starting a second one.
   */
  async pollOnce(): Promise<void> {
    if (this.running) return this.currentRun ?? undefined
    this.running = true
    const run = (async () => {
      try {
        await this.runCycle()
      } catch (err) {
        this.warn("pollOnce threw", err)
      } finally {
        this.running = false
        this.currentRun = null
      }
    })()
    // No `await` between the `running = true` above and this assignment, so a
    // coalescing caller always observes a non-null `currentRun`.
    this.currentRun = run
    return run
  }

  /**
   * Force a cycle that observes state as of *now*, awaited to completion.
   *
   * Unlike `pollOnce` (fired by the 5s timer, and which coalesces into an
   * already-running cycle), `pollNow` first drains any in-flight cycle — which
   * may have already scanned past the just-arrived message before the caller
   * acted — then runs a guaranteed-fresh cycle. This is what pull-to-refresh
   * needs: "ingest anything that has landed by the moment I pulled," not "join
   * whatever cycle happened to be mid-flight."
   */
  async pollNow(): Promise<void> {
    if (this.currentRun) {
      await this.currentRun.catch(() => {})
    }
    await this.pollOnce()
  }

  // ── Internal ──────────────────────────────────────────────────────────

  private async runCycle(): Promise<void> {
    await this.loadIfNeeded()

    const currentAccount = await this.opts.currentAccount()
    if (!currentAccount) {
      this.debug("cycle skipped — currentAccount returned null")
      return
    }

    if (!this.opts.xmtp.isReady()) {
      this.debug("cycle skipped — xmtp not ready")
      return
    }

    // installationId mismatch resets all cursors. Bound to the live
    // client so a backup-restore (new installationId, same inboxId)
    // triggers a reset rather than silently skipping unread messages.
    const liveInstallationId = this.opts.xmtp.installationId
    if (liveInstallationId && this.state.installationId !== liveInstallationId) {
      this.debug("installationId mismatch — resetting cursor map", {
        was: this.state.installationId,
        now: liveInstallationId,
      })
      this.state = {
        installationId: liveInstallationId,
        cursors: {},
      }
    }

    this.debug("cycle start", {
      tag: currentAccount.tag,
      l2Address: shortenId(currentAccount.l2Address),
      installationId: shortenId(liveInstallationId),
    })

    // Enumerate consented conversations. listConversations doesn't return
    // consent state inline — it's a per-conversation async call (see
    // useXmtpInbox.summarize precedent). Treat throw as "unknown" to keep
    // the conversation eligible.
    let allConversations: Conversation<any>[]
    try {
      allConversations = await this.opts.xmtp.listConversations()
    } catch (err) {
      this.warn("listConversations threw", err)
      return
    }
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

    // Round-robin checkpoint: start from `resumeConversationId` if any,
    // wrap around. If the saved id no longer matches a consented
    // conversation, start from the beginning.
    const startIdx = this.findResumeIndex(consented)
    const ordered: Conversation<any>[] = [
      ...consented.slice(startIdx),
      ...consented.slice(0, startIdx),
    ]

    let verifierBudget = this.verifierBudgetPerCycle
    let connectBackBudget = this.connectBackBudgetPerCycle
    let nextResumeId: string | undefined

    for (const conv of ordered) {
      // Note: we don't pre-bail on budget=0. processConversation handles
      // it and only marks exhaustedMidConversation when it actually had
      // a transfer message it couldn't process. A conversation with no
      // new transfer messages costs 0 budget and shouldn't push the
      // round-robin checkpoint forward.
      const result = await this.processConversation(
        conv,
        verifierBudget,
        connectBackBudget,
        currentAccount,
      )
      verifierBudget = result.budgetRemaining
      connectBackBudget = result.connectBackBudgetRemaining
      if (result.exhaustedMidConversation) {
        nextResumeId = getConvId(conv)
        break
      }
    }

    this.state.resumeConversationId = nextResumeId
    await this.persist()
    this.debug("cycle end", {
      verifierBudgetRemaining: verifierBudget,
      resumeConversationId: nextResumeId ?? null,
    })
  }

  /**
   * Like `filterConsented` but also returns a denied count for debug logs.
   * Kept as a single source of truth — `filterConsented` just discards
   * the count for the production hot path.
   */
  private async filterConsentedDebug(
    conversations: Conversation<any>[],
  ): Promise<{ consented: Conversation<any>[]; deniedCount: number }> {
    const consented: Conversation<any>[] = []
    let deniedCount = 0
    for (const c of conversations) {
      const asAny = c as unknown as { consentState?: () => Promise<string> }
      if (typeof asAny.consentState !== "function") {
        // SDK lacks the call — include defensively (matches useXmtpInbox
        // fallback for missing updateConsent).
        consented.push(c)
        continue
      }
      try {
        const state = await asAny.consentState()
        if (state === "denied") {
          deniedCount += 1
        } else {
          consented.push(c)
        }
      } catch {
        // Treat throw as unknown — eligible.
        consented.push(c)
      }
    }
    return { consented, deniedCount }
  }

  private findResumeIndex(consented: Conversation<any>[]): number {
    if (!this.state.resumeConversationId) return 0
    const idx = consented.findIndex((c) => getConvId(c) === this.state.resumeConversationId)
    return idx >= 0 ? idx : 0
  }

  /**
   * Process one conversation's messages newer than its cursor. Advances
   * the cursor for skipped (non-transfer) messages eagerly so we don't
   * re-scan text history every cycle. For AztecSendTransfer messages, the
   * cursor only advances after the receiver returns a terminal status
   * for that specific message.
   */
  private async processConversation(
    conv: Conversation<any>,
    budget: number,
    connectBackBudget: number,
    currentAccount: CurrentAccountInfo,
  ): Promise<{
    budgetRemaining: number
    connectBackBudgetRemaining: number
    exhaustedMidConversation: boolean
  }> {
    const convId = getConvId(conv)
    const cursor = this.state.cursors[convId] ?? 0

    let messages: DecodedMessage<any>[]
    try {
      messages = await this.opts.xmtp.messagesAfter(conv, cursor)
    } catch (err) {
      this.warn("messagesAfter failed", { convId, err })
      return {
        budgetRemaining: budget,
        connectBackBudgetRemaining: connectBackBudget,
        exhaustedMidConversation: false,
      }
    }

    // Defensive sort by (sentNs, id) — the SDK should return ascending
    // order, but we don't rely on it. Ties on sentNs are deduped via the
    // in-cycle just-seen set keyed by (sentNs, id).
    messages.sort((a, b) => {
      if (a.sentNs !== b.sentNs) return a.sentNs - b.sentNs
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
    let budgetRemaining = budget
    let connectBackBudgetRemaining = connectBackBudget

    for (const msg of messages) {
      const dedupKey = `${msg.sentNs}:${msg.id}`
      if (seen.has(dedupKey)) continue
      seen.add(dedupKey)

      // Connect-back handshake (sharer side). Dispatched BEFORE the transfer
      // type check / non-transfer skip so a connect-back is never silently
      // skipped. Uses its OWN per-cycle budget — never the verifier budget.
      if (msg.contentTypeId === CONNECT_BACK_TYPE_ID) {
        if (!this.opts.connectBackReceiver) {
          // No handler wired — treat like any other non-transfer content:
          // advance the cursor and move on (no re-loop).
          advancedTo = msg.sentNs
          continue
        }

        if (connectBackBudgetRemaining === 0) {
          // Connect-back budget exhausted; hold the line at the last
          // successfully-processed message and resume next cycle.
          this.state.cursors[convId] = advancedTo
          return {
            budgetRemaining,
            connectBackBudgetRemaining: 0,
            exhaustedMidConversation: true,
          }
        }

        let uuid: string
        try {
          const content = msg.content() as { uuid?: unknown }
          if (typeof content?.uuid !== "string" || content.uuid.length === 0) {
            // Malformed / un-decodable connect-back — skip it (advance).
            advancedTo = msg.sentNs
            continue
          }
          uuid = content.uuid
        } catch (err) {
          this.warn("decoding connect-back failed", { convId, msgId: msg.id, err })
          advancedTo = msg.sentNs
          continue
        }

        // Resolve the authenticated sender. Async, may be null — the receiver
        // treats a null sender as a terminal no-add.
        let senderXmtpAddress: string | null
        try {
          senderXmtpAddress = await this.opts.xmtp.getDmPeerAddress(conv)
        } catch (err) {
          this.warn("getDmPeerAddress threw for connect-back", { convId, msgId: msg.id, err })
          senderXmtpAddress = null
        }

        connectBackBudgetRemaining -= 1

        let cbResult: ConnectBackStatus
        try {
          cbResult = await this.opts.connectBackReceiver.process({
            uuid,
            senderXmtpAddress,
            ownXmtpAddress: this.opts.ownXmtpAddress ?? null,
          })
        } catch (err) {
          // The receiver is designed never to throw; a throw here is treated
          // as deferred — hold the cursor and re-present next cycle.
          this.warn("connectBackReceiver.process threw", { convId, msgId: msg.id, err })
          this.state.cursors[convId] = advancedTo
          return { budgetRemaining, connectBackBudgetRemaining, exhaustedMidConversation: false }
        }

        this.debug("connect-back result", {
          convId: shortenId(convId),
          msgId: shortenId(msg.id),
          status: cbResult.status,
        })

        if (cbResult.status === "deferred") {
          // Hold the line — re-present this connect-back next cycle.
          this.state.cursors[convId] = advancedTo
          return { budgetRemaining, connectBackBudgetRemaining, exhaustedMidConversation: false }
        }

        // accepted (terminal) — advance.
        advancedTo = msg.sentNs
        continue
      }

      if (msg.contentTypeId !== AZTEC_SEND_TRANSFER_TYPE_ID) {
        // Non-transfer content (text, reaction, etc.) — advance cursor
        // and skip. No verifier budget consumed.
        advancedTo = msg.sentNs
        continue
      }

      if (budgetRemaining === 0) {
        // Budget exhausted; commit advances so far and bail out of this
        // conversation. The caller signals next-cycle resume here.
        this.state.cursors[convId] = advancedTo
        return { budgetRemaining: 0, connectBackBudgetRemaining, exhaustedMidConversation: true }
      }

      let content: AztecSendTransferContent
      try {
        content = msg.content() as AztecSendTransferContent
      } catch (err) {
        this.warn("decoding payment metadata failed", { convId, msgId: msg.id, err })
        advancedTo = msg.sentNs
        continue
      }

      budgetRemaining -= 1

      let result: ReceiveStatus
      try {
        result = await this.opts.receiver.processMessage({
          content,
          peerAddress: "",
          xmtpMessageId: msg.id,
          receivedAtMs: Math.floor(msg.sentNs / 1_000_000),
          currentAccount,
        })
      } catch (err) {
        // Per-message throw is treated as deferred — leave cursor at
        // the last successful advance and the message will be re-presented
        // on the next cycle.
        this.warn("receiver.processMessage threw", { convId, msgId: msg.id, err })
        this.state.cursors[convId] = advancedTo
        return { budgetRemaining, connectBackBudgetRemaining, exhaustedMidConversation: false }
      }

      this.debug("receiver result", {
        convId: shortenId(convId),
        msgId: shortenId(msg.id),
        status: result.status,
        txHash: "txHash" in result ? shortenId(result.txHash) : undefined,
      })

      if (result.status === "deferred") {
        if (result.reason === "block-not-yet-available" && result.pendingHint) {
          if (!this.opts.hintStore) {
            this.warn("block-not-yet-available returned pendingHint but no hintStore is wired", {
              convId,
              msgId: msg.id,
            })
            this.state.cursors[convId] = advancedTo
            return { budgetRemaining, connectBackBudgetRemaining, exhaustedMidConversation: false }
          }

          try {
            await this.opts.hintStore.upsertHint({
              ...result.pendingHint,
              accountAddress: currentAccount.l2Address,
              networkId: currentAccount.rollupId,
              receivedAt: Date.now(),
            })
          } catch (err) {
            this.warn("pending hint write failed", { convId, msgId: msg.id, err })
            this.state.cursors[convId] = advancedTo
            return { budgetRemaining, connectBackBudgetRemaining, exhaustedMidConversation: false }
          }

          advancedTo = msg.sentNs
          continue
        }

        // Hold the line at the last successfully-processed message. The
        // next cycle will re-feed this one and any after it.
        this.state.cursors[convId] = advancedTo
        return { budgetRemaining, connectBackBudgetRemaining, exhaustedMidConversation: false }
      }

      // accepted | rejected | duplicate: terminal for this message; advance.
      advancedTo = msg.sentNs
    }

    this.state.cursors[convId] = advancedTo
    this.debug("conv done", {
      convId: shortenId(convId),
      cursorAfter: advancedTo,
      budgetRemaining,
      connectBackBudgetRemaining,
    })
    return { budgetRemaining, connectBackBudgetRemaining, exhaustedMidConversation: false }
  }

  private async loadIfNeeded(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const json = await this.opts.asyncStorage.getItem(CURSOR_STORAGE_KEY)
      if (!json) return
      const parsed = JSON.parse(json) as CursorMap
      if (
        parsed &&
        typeof parsed === "object" &&
        parsed.cursors &&
        typeof parsed.cursors === "object"
      ) {
        this.state = {
          installationId: parsed.installationId ?? null,
          cursors: { ...parsed.cursors },
          resumeConversationId: parsed.resumeConversationId,
        }
      }
    } catch (err) {
      this.warn("loading cursor map failed", err)
    }
  }

  private async persist(): Promise<void> {
    try {
      await this.opts.asyncStorage.setItem(CURSOR_STORAGE_KEY, JSON.stringify(this.state))
    } catch (err) {
      this.warn("persisting cursor map failed", err)
    }
  }

  private warn(...args: unknown[]): void {
    if (this.opts.logger) this.opts.logger.warn("[XmtpInboxReceiverDriver]", ...args)
    else console.warn("[XmtpInboxReceiverDriver]", ...args)
  }

  /** No-op when `opts.debug` is false. */
  private debug(...args: unknown[]): void {
    if (!this.debugEnabled) return
    if (this.opts.logger) this.opts.logger.log("[XmtpInboxReceiverDriver]", ...args)
    else console.log("[XmtpInboxReceiverDriver]", ...args)
  }
}

function getConvId(c: Conversation<any>): string {
  return (c as unknown as { id: string }).id
}

/** First 8 chars of a hex/id-like string + "…" — keeps debug logs compact. */
function shortenId(id: string | null | undefined): string | null {
  if (!id) return null
  return id.length > 8 ? `${id.slice(0, 8)}…` : id
}
