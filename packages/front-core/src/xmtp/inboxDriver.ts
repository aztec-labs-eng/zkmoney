/**
 * XmtpInboxReceiverDriver — walks the consented XMTP conversations and
 * dispatches payment-request messages to their receiver. (Incoming transfers
 * are chain-native — `TransferEventScanner` — and never ride XMTP.)
 *
 * Why this exists: per-conversation chat hooks only process the
 * currently-open DM. This driver runs independently of any tab / hook so
 * lifecycle messages land for every consented conversation.
 *
 * The Runtime runs it, through the inbox's Tasks (`inboxTasks`): one holds
 * `stream`, one runs the cheap `probeOnce` every 5s and one the full
 * `pollOnce` sweep every 2 min, while the page shows.
 *
 * Streaming: a stream fast-path plus a tiered backstop. The driver consumes
 * the client port's `subscribeAllMessages` / `syncAllConversations`
 * primitives; the per-conversation cursor + request budget below stay
 * authoritative — the stream is only a "this conversation changed" signal,
 * never a trusted content source.
 *
 * Correctness invariants:
 *   - Cursor map is bound to the live xmtpInstallationId. On mismatch
 *     (backup-restore rotates the installation), all per-conversation
 *     cursors reset; the in-lock txHash idempotency at the store layer
 *     defends against duplicate rows on the reprocess. A history replay
 *     (history imported after the cursors moved) resets them the same way.
 *   - Cursor advances on accepted | rejected | duplicate. On deferred
 *     (or a per-message throw), the cursor stays unmoved and the
 *     message is re-presented on the next cycle.
 *   - Cursor math is bigint (ns timestamps exceed 2^53).
 *   - Request budget is global per pollOnce (10); when exhausted,
 *     the next cycle resumes from `resumeConversationId` so under
 *     sustained backlog every conversation is eventually visited.
 *   - All persistence happens in one storage write at end of cycle.
 *     A mid-cycle crash drops the in-memory advances; reprocessed rows
 *     hit the store-layer idempotency.
 *   - Cursors that do not load stop every cycle: a cycle over empty
 *     cursors would replay the inbox.
 */

import { bestEffort, bestEffortSync, WalletError } from "@obsidion/core/errors"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"

import type { XmtpCursorMap, XmtpCursors } from "../engine/messaging/xmtpCursors"
import { within } from "../engine/runtime/runtime"
import type { RequestReceiveStatus } from "./requestReceiverTypes"
import type { InboxConversation, InboxMessage, XmtpClientManagerLike } from "./types"

/**
 * Structural surface the driver consumes from `RequestReceiver`, so a hand-rolled fake satisfies
 * it in tests.
 */
export interface RequestReceiverLike {
  process(input: {
    content: AztecPaymentRequestContent
    senderXmtpAddresses: string[]
    sentAt: number
  }): Promise<RequestReceiveStatus>
}

// Per-cycle cap for payment requests. Each is cheap (a local storage write, no PXE call) and rare,
// so a small cap is plenty.
const REQUEST_BUDGET_PER_CYCLE = 10

// Stream-driven dirty drain. A burst of markDirty() calls costs one drain plus
// one trailing drain, and a single drain syncs at most this many conversations so
// an attacker minting many conversations can't drive unbounded sync work — the
// overflow stays dirty for the next drain.
const MAX_DIRTY_DRAIN_BATCH = 20

// Deadline: if a consumer's inner work (network RPC / PXE proof) hangs, the
// single-consumer `running` guard must not stay true forever and silently stop
// ALL ingestion. The deadline sits well above any legitimate full-drain time, so
// only a true hang trips it; past it the guard is released and the next tick runs.
const CONSUMER_DEADLINE_MS = 5 * 60_000

// Hardcoded to match the string the XMTP SDKs put on the decoded message's
// content-type id. Bumping the codec version requires updating this string
// everywhere it is matched.
// Payment-request content type. Mirrors `AztecPaymentRequestContentTypeId` from `@obsidion/sdk`.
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
  /**
   * Payment-request handler. Optional — when omitted, payment-request messages
   * are treated like any other unhandled content (cursor advances, no
   * processing).
   */
  requestReceiver?: RequestReceiverLike
  /**
   * Resolves the current Aztec account context (rollup scoping for the
   * request lane). Returns null when no account is available (locked /
   * mid-switch); the driver defers the cycle in that case.
   */
  currentAccount: () => Promise<CurrentAccountInfo | null>
  cursors: XmtpCursors
  /** Platform logger; defaults to `console`. */
  logger?: DriverLogger
  /** Override for tests; defaults to REQUEST_BUDGET_PER_CYCLE. */
  requestBudgetPerCycle?: number
  /**
   * Verbose per-cycle logging for development. When true, the driver
   * emits a structured trace of every cycle: current account, conversation
   * counts, consent filter outcomes, per-conversation message counts +
   * content type IDs, and per-message receiver results. Off in production.
   */
  debug?: boolean
}

export class XmtpInboxReceiverDriver {
  private readonly requestBudgetPerCycle: number
  private readonly debugEnabled: boolean
  // Single consumer guard: pollOnce (full sweep / probe tick) and drainDirty
  // (stream-driven) both run through `running`, so only one consumer at a time
  // writes the cursor map + liveRequestBudget. This is the load-bearing
  // concurrency invariant — a second unguarded entry point would race the cursor.
  private running = false
  private currentRun: Promise<void> | null = null
  private state: XmtpCursorMap = { installationId: null, cursors: {} }
  private loading: Promise<boolean> | null = null
  private historyReplayPending = false

  // ── Stream-driven dirty drain ──
  private readonly dirtyIds = new Set<string>()
  private pendingDrain = false
  // Request budget shared across triggers, refilled at the top of each
  // full sweep / probe tick (NOT per call) so a stream drain and a sweep can't
  // each grab a fresh 10 and silently multiply the DoS bound.
  private liveRequestBudget: number

  // ── Stream fast-path ──
  private readonly topicToId = new Map<string, string>()

  constructor(private readonly opts: XmtpInboxReceiverDriverOptions) {
    this.requestBudgetPerCycle = opts.requestBudgetPerCycle ?? REQUEST_BUDGET_PER_CYCLE
    this.debugEnabled = opts.debug ?? false
    this.liveRequestBudget = this.requestBudgetPerCycle
  }

  /**
   * Run one full sweep: the unconditional correctness net, which the inbox's
   * sweep Task runs every 2 min.
   * Re-entrant calls coalesce into the in-flight cycle — a concurrent caller
   * gets back the running cycle's promise rather than starting a second one.
   */
  async pollOnce(): Promise<void> {
    if (this.running) return this.currentRun ?? undefined
    return this.startRun("pollOnce", async () => {
      this.liveRequestBudget = this.requestBudgetPerCycle // refill at the tick (shared across triggers)
      await this.runCycle()
    })
  }

  /**
   * Force a fresh full cycle on demand — pull-to-refresh / receive catch-up.
   * Unlike `pollOnce` (which coalesces into an already-running cycle), `pollNow`
   * first drains whatever cycle is in flight, THEN runs a guaranteed-fresh one:
   * the in-flight cycle may have snapshotted the conversation list before the
   * just-arrived message landed, so only a cycle that starts after the trigger
   * is guaranteed to see it.
   */
  async pollNow(): Promise<void> {
    if (this.currentRun) await this.currentRun
    await this.pollOnce()
  }

  /**
   * Read every conversation again from its start: history imported after the cursors moved sits
   * below them. The next cycle resets the cursors as an installation change does.
   */
  requestHistoryReplay(): void {
    this.historyReplayPending = true
  }

  /**
   * Cheap stall-defense tick (the probe Task's, every 5s). One batched network sync of unread
   * conversations, then a local-read sweep (no per-conversation network sync) — so
   * steady-state network cost is O(1), not O(consented conversations). The rare
   * full `pollOnce` sweep remains the unconditional correctness net (the probe
   * only covers what `syncAllConversations` deems unread).
   */
  async probeOnce(): Promise<void> {
    if (this.running) return this.currentRun ?? undefined
    return this.startRun("probeOnce", async () => {
      this.liveRequestBudget = this.requestBudgetPerCycle // refill at the tick (shared across triggers)
      await this.runProbe()
    })
  }

  private async runProbe(): Promise<void> {
    if (!this.opts.xmtp.isReady() || !(await this.loadCursors())) return
    // Proceed to the local sweep anyway — it reads whatever is already local;
    // the next probe / full sweep retries the network sync.
    await bestEffort("messaging.failed", this.opts.xmtp.syncAllConversations())
    await this.runCycle(true)
  }

  /**
   * Mark a conversation as having (possibly) new messages. Called by the stream
   * fast-path. A drain runs at once, or once the consumer in flight ends, so a
   * burst costs one drain plus one trailing drain; the drain re-reads
   * authoritatively via the cursor and verifies — the mark is only a "this
   * conversation changed" signal, never trusted content.
   */
  markDirty(conversationId: string): void {
    this.dirtyIds.add(conversationId)
    void this.drainDirty()
  }

  /**
   * Acquire the single-consumer guard, run `body`, and publish the in-flight
   * promise as `currentRun` so `pollNow` can await whatever is running before it
   * forces a fresh cycle. A body that runs past CONSUMER_DEADLINE_MS releases the
   * guard and runs on. On release, a dirty drain requested while a consumer was
   * running (trailing-edge coalescing) runs. Callers must check `this.running`
   * first — it assumes the guard is free.
   */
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
      // Clear currentRun BEFORE releasing: the trailing drainDirty publishes
      // its own currentRun, and clearing after would clobber that handle.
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

  /**
   * Drain the dirty set now, or, if a consumer (pollOnce or another drainDirty)
   * is mid-flight, once it ends via the trailing-edge flag.
   */
  private async drainDirty(): Promise<void> {
    if (this.running) {
      this.pendingDrain = true
      return
    }
    await this.startRun("drainDirty", () => this.runDirtyCycle())
  }

  // ── Stream fast-path ─────────────────────────────────────────────────────

  /**
   * Hold the message stream until it closes or `signal` aborts, and route each
   * delivered message to markDirty. The stream is a signal — only `msg.topic`
   * is read; the drain re-reads + verifies authoritatively. The SDKs never
   * reconnect a stream, so the Task that holds it opens another once one closes,
   * and backs off while one fails to open; the probe and full sweep read
   * meanwhile. An abort cancels the subscription.
   */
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
      // Brand-new conversation: refresh the map from the list and retry once.
      await this.refreshTopicMap()
      id = this.topicToId.get(topic)
    }
    // An unresolved topic is dropped — the probe / full sweep picks it up.
    if (id) this.markDirty(id)
  }

  /**
   * Rebuild the topic->id map from the conversation list (each conversation
   * carries `.topic` and `.id`). The stream delivers `msg.topic`; the cursor map
   * is keyed by `conversation.id`.
   */
  private async refreshTopicMap(): Promise<void> {
    const convs = await bestEffort("messaging.failed", this.opts.xmtp.listConversations())
    if (!convs) return
    this.topicToId.clear()
    for (const c of convs) {
      if (c.topic) this.topicToId.set(c.topic, c.id)
    }
  }

  // ── Internal ──────────────────────────────────────────────────────────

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

    // installationId mismatch resets all cursors. Bound to the live
    // client so a backup-restore (new installationId, same inboxId)
    // triggers a reset rather than silently skipping unread messages.
    // A history replay resets them the same way.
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

    // Enumerate consented conversations. listConversations doesn't return
    // consent state inline — it's a per-conversation async call. Treat throw
    // as "unknown" to keep the conversation eligible.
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

    // Round-robin checkpoint: start from `resumeConversationId` if any,
    // wrap around. If the saved id no longer matches a consented
    // conversation, start from the beginning.
    const startIdx = this.findResumeIndex(consented)
    const ordered: InboxConversation[] = [
      ...consented.slice(startIdx),
      ...consented.slice(0, startIdx),
    ]

    // The request budget was refilled at the consumer tick (pollOnce /
    // probeOnce); the sweep and any stream drains between ticks consume from
    // the same counter.
    const { exhaustedConvId } = await this.drainConversations(ordered, local)

    this.state.resumeConversationId = exhaustedConvId
    await this.persist()
    this.debug("cycle end", {
      resumeConversationId: exhaustedConvId ?? null,
    })
  }

  /**
   * Drain an already-ordered list of conversations under the shared
   * request budget. Extracted from runCycle so the full sweep, the
   * stream-driven dirty drain, and the probe share one budget-aware,
   * cursor-aware loop. Does NOT touch `resumeConversationId` — that
   * round-robin checkpoint belongs to the full sweep and stays in runCycle.
   *
   * Returns, when the budget was exhausted partway through a conversation,
   * that conversation's id (so the full sweep can set its round-robin resume
   * point).
   */
  private async drainConversations(
    conversations: InboxConversation[],
    local = false,
  ): Promise<{ exhaustedConvId?: string }> {
    let exhaustedConvId: string | undefined
    for (const conv of conversations) {
      // We don't pre-bail on a zero request budget. processConversation
      // handles it and only marks exhaustedMidConversation when it actually
      // had a payment-request message it couldn't process — a
      // conversation with no such messages costs 0 budget and shouldn't push
      // the checkpoint forward.
      const result = await this.processConversation(conv, this.liveRequestBudget, local)
      this.liveRequestBudget = result.requestBudgetRemaining
      if (result.exhaustedMidConversation) {
        exhaustedConvId = conv.id
        break
      }
    }
    return { exhaustedConvId }
  }

  /**
   * Drain the dirty set: resolve ids -> live conversations, re-check consent
   * (allowed before unknown), cap the batch, and run the shared drain loop under
   * the shared budget. New marks that arrive mid-drain re-accumulate and are
   * picked up by the trailing-edge re-run.
   */
  private async runDirtyCycle(): Promise<void> {
    if (!(await this.loadCursors())) return
    const currentAccount = await this.opts.currentAccount()
    if (!currentAccount) return
    if (!this.opts.xmtp.isReady()) return

    // Snapshot + CAP, then clear. Cap the snapshot (not just the drain) so an
    // unknown-consent conversation flood can't drive O(N) findConversation /
    // consentState work per drain — overflow ids are re-queued and drained on a
    // later tick. Marks arriving during the drain re-accumulate and are caught by
    // the trailing-edge re-run.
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
      // An unresolvable id (conversation not in the local DB yet) is dropped;
      // the probe / full sweep picks it up once listConversations sees it.
      if (conv) resolved.push(conv)
    }
    if (resolved.length === 0) return

    // Already capped at the snapshot — consent-order (allowed before unknown), drain.
    const batch = await this.consentOrdered(resolved)
    if (batch.length === 0) return

    const { exhaustedConvId } = await this.drainConversations(batch)

    if (exhaustedConvId) {
      // Budget ran out partway: re-queue the exhausted conversation + the rest of
      // this batch. Don't trigger an immediate re-drain (it would busy-loop on a
      // zero budget) — the next sweep / probe tick refreshes the budget.
      const idx = batch.findIndex((c) => c.id === exhaustedConvId)
      if (idx >= 0) for (const conv of batch.slice(idx)) this.dirtyIds.add(conv.id)
    } else if (this.dirtyIds.size > 0 && this.liveRequestBudget > 0) {
      // Overflow / new marks remain and budget is left — keep draining.
      this.pendingDrain = true
    }

    await this.persist()
  }

  /**
   * Re-check consent at drain time and order allowed-consent conversations before
   * unknown-consent ones, so an unknown-consent flood can't starve allowed
   * senders for the shared budget. Denied are dropped; a missing/throwing
   * consentState() is treated as unknown (eligible, low priority).
   */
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

  /**
   * Full-sweep consent filter: drop denied conversations, keep allowed +
   * unknown, and return a denied count for debug logs. The dirty drain uses
   * `consentOrdered` instead (same eligibility rule, but it also priority-orders
   * allowed before unknown for the shared budget).
   */
  private async filterConsentedDebug(
    conversations: InboxConversation[],
  ): Promise<{ consented: InboxConversation[]; deniedCount: number }> {
    const consented: InboxConversation[] = []
    let deniedCount = 0
    for (const c of conversations) {
      if (typeof c.consentState !== "function") {
        // SDK lacks the call — include defensively (matches the inbox UI's
        // fallback for a missing consent surface).
        consented.push(c)
        continue
      }
      // A failed read is unknown: eligible.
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

  /**
   * Process one conversation's messages newer than its cursor, dispatching
   * payment-request content to its receiver under the shared request budget.
   * Any other content (text, reactions, connect-backs, legacy transfer DMs)
   * advances the cursor immediately as
   * skipped — no receiver call, no budget spent.
   */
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

    // The probe reads locally (syncAllConversations already pulled the network
    // state); the full sweep does a per-conversation network sync.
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

    // Defensive sort by (sentNs, id) — the SDK should return ascending
    // order, but we don't rely on it. Ties on sentNs are deduped via the
    // in-cycle just-seen set keyed by (sentNs, id).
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

      // Payment request (announce / fulfilled / declined), under the per-cycle budget.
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
        // The XMTP SDK swallows codec schema errors and returns undefined content
        // (e.g. a message kind the current schema no longer accepts). Skip, don't wedge.
        if (!requestContent?.kind) {
          this.warn("undecodable payment-request content; skipping", { convId, msgId: msg.id })
          advancedTo = sentNs
          continue
        }

        requestBudgetRemaining -= 1

        // Authenticated sender for the receiver's tag check. A read that fails holds the cursor,
        // as a receiver that throws does, so a later cycle delivers the request instead of the
        // binding gate ignoring it for good.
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
          // The receiver never throws; a throw is treated as deferred — hold
          // the cursor and re-present next cycle.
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

        // accepted | duplicate | ignored: terminal for this message; advance.
        advancedTo = sentNs
        continue
      }

      // Any other content (text, reaction, legacy transfer DMs) — advance
      // cursor and skip. No budget consumed.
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

  /**
   * False once the saved cursors fail to load. The store never retries its load, so the driver
   * keeps that answer: it warns once, and every later probe or cycle stops here, before it calls the
   * client, and receives nothing in this session. The inbox reads it before it starts its Tasks.
   */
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

  /** No-op when `opts.debug` is false. */
  private debug(...args: unknown[]): void {
    if (!this.debugEnabled) return
    ;(this.opts.logger ?? console).log("[XmtpInboxReceiverDriver]", ...args)
  }
}

function toNs(v: number | bigint): bigint {
  return typeof v === "bigint" ? v : BigInt(v)
}

/** First 8 chars of a hex/id-like string + "…" — keeps debug logs compact. */
function shortenId(id: string | null | undefined): string | null {
  if (!id) return null
  return id.length > 8 ? `${id.slice(0, 8)}…` : id
}
