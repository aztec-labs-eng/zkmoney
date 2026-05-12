/**
 * useXmtpConversation — React hook that owns an XMTP DM with a peer
 * identified by their Aztec tag.
 *
 * Responsibilities:
 *   - Resolve the peer's `xmtpAddress` via ens-gateway `/resolve-l2`
 *   - Open (or find) the DM with that peer
 *   - Expose decoded messages as a raw `XmtpRawMessage[]` (verification +
 *     rendering policy live upstream — the consuming screen owns the PXE
 *     context needed for verification)
 *   - Provide `sendText` and `sendTransfer` helpers bound to the DM
 *   - Poll for new messages on a light interval (streaming comes in Unit 7+)
 *
 * Degrades silently when the registry can't resolve, the client isn't
 * ready yet, or the peer isn't reachable over XMTP. The hook never throws
 * — consumers read `state.status` + `state.error` for diagnostics.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import {
  CodecDecodeError,
  type AztecSendTransferContent,
} from "@obsidion/sdk"

import { normalizeTag, useAztecContext, type TransferReceiver } from "@obsidion/front-core"
import type { Dm } from "@xmtp/react-native-sdk"
import type { DecodedMessage, DecodedMessageUnion } from "@xmtp/react-native-sdk"

import { TagService } from "@obsidion/front-core"

import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { ENS_GATEWAY_URL } from "../config"

const TEXT_CONTENT_TYPE_ID = "xmtp.org/text:1.0"
const AZTEC_SEND_TRANSFER_TYPE_ID = "obsidion.xyz/aztec-send-transfer:1.1"

const REFRESH_INTERVAL_MS = 5_000

/**
 * Per-hook-mount limit on calls into the TransferReceiver verifier. Bounds
 * the worst case where an attacker DMs a flood of valid-looking
 * `AztecSendTransfer` messages — each verifier call simulates an
 * `offchain_receive` on the local PXE, which is CPU/battery-expensive.
 * After K invocations the wiring short-circuits subsequent incoming
 * messages and marks them as `flushed` for the lifetime of this mount.
 */
const RECEIVER_VERIFIER_CAP = 50

/**
 * Soft-retry budget for `deferred("verifier-rejected-transient")`. The
 * receiver returns this when the verifier returns `false`; the wiring
 * re-attempts on the next poll. After M consecutive transient defers for
 * the same message id, the wiring synthesizes
 * `rejected("verifier-rejected-final")` and flushes the message.
 */
const RECEIVER_SOFT_RETRY_BUDGET = 2

/**
 * Overall per-message defer budget (any DeferReason). Bounds re-attempts
 * for verifier throws, no-account states, tag-resolver outages, etc.
 */
const RECEIVER_DEFER_BUDGET = 5

export type XmtpRawMessage =
  | {
      kind: "text"
      messageId: string
      timestamp: number
      direction: "incoming" | "outgoing"
      body: string
    }
  | {
      kind: "payment-metadata"
      messageId: string
      timestamp: number
      direction: "incoming" | "outgoing"
      content: AztecSendTransferContent
    }
  | {
      kind: "unknown"
      messageId: string
      timestamp: number
      direction: "incoming" | "outgoing"
      contentTypeId: string
      fallbackText?: string
    }

export interface UseXmtpConversationState {
  status: "idle" | "resolving" | "opening" | "ready" | "failed"
  messages: XmtpRawMessage[]
  error?: string
  peerXmtpAddress?: string
}

export interface UseXmtpConversationApi {
  state: UseXmtpConversationState
  refresh: () => Promise<void>
  sendText: (body: string) => Promise<string | null>
  sendTransfer: (
    content: AztecSendTransferContent,
  ) => Promise<string | null>
}

export interface UseXmtpConversationParams {
  /** Aztec tag of the peer. When provided, ens-gateway forward-resolves it. */
  peerAztecTag?: string
  /**
   * XMTP Ethereum address of the peer. When provided without a tag (e.g.
   * inbound Requests from non-Obsidion senders), the DM is opened directly
   * and no forward resolve is attempted.
   */
  peerXmtpAddress?: string
  /**
   * Optional receive-pipeline wiring. When both `transferReceiver` and
   * `currentAccount` are supplied, every incoming `AztecSendTransfer`
   * message that arrives via `refresh()` is run through the receiver to
   * verify the on-chain transfer and ingest a `direction:"in"` record into
   * the local transaction store. When either is missing, incoming messages
   * still appear in `state.messages` but no store side-effect runs —
   * preserving the hook's pre-existing display-only behavior.
   */
  transferReceiver?: TransferReceiver
  currentAccount?: { tag: string; l2Address: string; rollupId: string }
}

export function useXmtpConversation(
  params: UseXmtpConversationParams | string | undefined,
): UseXmtpConversationApi {
  const normalized = useMemo(
    () => (typeof params === "string" ? { peerAztecTag: params } : params ?? {}),
    [params],
  )

  const [state, setState] = useState<UseXmtpConversationState>({
    status: "idle",
    messages: [],
  })
  const dmRef = useRef<Dm<any> | null>(null)
  const peerXmtpAddressRef = useRef<string | undefined>(undefined)

  // Receive-pipeline wiring state. Kept in refs so the polling closure in
  // `refresh()` reads the latest values without retriggering the
  // open-DM / interval effects.
  const transferReceiverRef = useRef<TransferReceiver | undefined>(normalized.transferReceiver)
  const currentAccountRef = useRef(normalized.currentAccount)
  useEffect(() => {
    transferReceiverRef.current = normalized.transferReceiver
    currentAccountRef.current = normalized.currentAccount
  }, [normalized.transferReceiver, normalized.currentAccount])

  // Per-mount state for the receiver dispatch loop:
  //   inflight       — messages currently being processed; suppresses
  //                    re-entrancy when the next poll arrives before the
  //                    verifier completes for a long PXE call.
  //   deferCounts    — total deferred attempts per message id; bounded by
  //                    RECEIVER_DEFER_BUDGET.
  //   transientCounts — `verifier-rejected-transient` counter per message
  //                    id; bounded by RECEIVER_SOFT_RETRY_BUDGET before the
  //                    wiring synthesizes a final rejection.
  //   flushed        — terminal: rejected / accepted / duplicate / budget
  //                    exhausted. Subsequent poll observations are
  //                    short-circuited so we never re-pay PXE for these.
  //   verifierInvocations — running count of verifier calls (any outcome).
  //                    Hits RECEIVER_VERIFIER_CAP → synthetic
  //                    `rejected("rate-limited")` for all subsequent
  //                    messages this mount.
  const inflightRef = useRef<Set<string>>(new Set())
  const deferCountsRef = useRef<Map<string, number>>(new Map())
  const transientCountsRef = useRef<Map<string, number>>(new Map())
  const flushedRef = useRef<Set<string>>(new Set())
  const verifierInvocationsRef = useRef<number>(0)

  // Track XMTP manager readiness so the open-DM effect waits for a warm
  // client. Without this, opening a chat before XmtpClientManager.bootstrap
  // completes leaves the hook in `status: "failed"` permanently because no
  // dependency ever changes to retrigger openDm.
  const [managerReady, setManagerReady] = useState(
    () => XmtpClientManager.getInstance().isReady(),
  )
  useEffect(() => {
    const unsubscribe = XmtpClientManager.getInstance().subscribe((s) => {
      setManagerReady(s.status === "ready")
    })
    return unsubscribe
  }, [])

  const normalizedTag = useMemo(
    () => (normalized.peerAztecTag ? normalizeTag(normalized.peerAztecTag) : ""),
    [normalized.peerAztecTag],
  )
  const directAddress = normalized.peerXmtpAddress

  // The hex rollup address from the live Aztec context — same value the rest
  // of the app uses for resolveL2 / register-tag. The previous static
  // `ROLLUP_ID` env-var import resolved to "" in dev and made every resolve
  // call 400 with "Missing or invalid query parameter: rollup".
  const { rollupAddress } = useAztecContext()

  const openDm = useCallback(async () => {
    if (!normalizedTag && !directAddress) return
    const manager = XmtpClientManager.getInstance()
    if (!manager.isReady()) {
      setState((s) => ({
        ...s,
        status: "failed",
        error: "XMTP client not ready — bootstrap first",
      }))
      return
    }

    setState((s) => ({ ...s, status: "resolving" }))
    try {
      let xmtpAddress: string | undefined = directAddress

      if (!xmtpAddress && normalizedTag) {
        if (!rollupAddress) {
          setState((s) => ({
            ...s,
            status: "failed",
            error: "no rollup address from context",
          }))
          return
        }
        const tagService = new TagService(ENS_GATEWAY_URL)
        const resolved = await tagService.resolveL2(normalizedTag, rollupAddress)
        if ("retired" in resolved) {
          setState((s) => ({
            ...s,
            status: "failed",
            error: `tag retired (successor: ${resolved.successor})`,
          }))
          return
        }
        if (!resolved.xmtpAddress) {
          setState((s) => ({
            ...s,
            status: "failed",
            error: "peer has no xmtp binding",
          }))
          return
        }
        xmtpAddress = resolved.xmtpAddress
      }

      if (!xmtpAddress) {
        setState((s) => ({ ...s, status: "failed", error: "no peer address" }))
        return
      }
      peerXmtpAddressRef.current = xmtpAddress

      setState((s) => ({ ...s, status: "opening", peerXmtpAddress: xmtpAddress }))
      const dm = await manager.findOrCreateDm(xmtpAddress)
      dmRef.current = dm
      setState((s) => ({ ...s, status: "ready" }))
    } catch (err) {
      setState((s) => ({
        ...s,
        status: "failed",
        error: err instanceof Error ? err.message : String(err),
      }))
    }
  }, [normalizedTag, directAddress, rollupAddress])

  /**
   * Run any incoming payment-metadata messages through the receiver
   * pipeline. Outgoing messages, duplicates we've already processed, and
   * messages past the per-mount verifier cap are skipped.
   *
   * Each message is awaited independently inside `Promise.all` so the
   * caller can `void` the whole batch without blocking the next poll's
   * `refresh()`.
   */
  const dispatchIncomingTransfers = useCallback(
    async (raws: XmtpRawMessage[], peerAddress: string) => {
      const receiver = transferReceiverRef.current
      const currentAccount = currentAccountRef.current
      if (!receiver || !currentAccount) return

      await Promise.all(
        raws
          .filter(
            (r): r is XmtpRawMessage & { kind: "payment-metadata" } =>
              r.kind === "payment-metadata" && r.direction === "incoming",
          )
          .filter((r) => !flushedRef.current.has(r.messageId))
          .filter((r) => !inflightRef.current.has(r.messageId))
          .map(async (r) => {
            // K-cap defends against PXE-simulation DoS via XMTP spam.
            // We check BEFORE marking inflight so a flood can't drain the
            // ref into a half-state.
            if (verifierInvocationsRef.current >= RECEIVER_VERIFIER_CAP) {
              flushedRef.current.add(r.messageId)
              console.warn("[useXmtpConversation] receiver cap reached", {
                messageId: r.messageId,
                cap: RECEIVER_VERIFIER_CAP,
              })
              return
            }

            inflightRef.current.add(r.messageId)
            verifierInvocationsRef.current += 1
            try {
              const result = await receiver.processMessage({
                content: r.content,
                peerAddress,
                xmtpMessageId: r.messageId,
                receivedAtMs: r.timestamp,
                currentAccount,
              })

              if (
                result.status === "accepted" ||
                result.status === "duplicate" ||
                result.status === "rejected"
              ) {
                // Terminal — never re-attempt this message.
                flushedRef.current.add(r.messageId)
                transientCountsRef.current.delete(r.messageId)
                deferCountsRef.current.delete(r.messageId)
                return
              }

              // Deferred. Decide whether to keep retrying or escalate to a
              // synthetic final rejection.
              const deferCount = (deferCountsRef.current.get(r.messageId) ?? 0) + 1
              deferCountsRef.current.set(r.messageId, deferCount)

              if (result.reason === "verifier-rejected-transient") {
                const transientCount =
                  (transientCountsRef.current.get(r.messageId) ?? 0) + 1
                transientCountsRef.current.set(r.messageId, transientCount)
                if (transientCount > RECEIVER_SOFT_RETRY_BUDGET) {
                  // The wiring owns this synthesis — the receiver itself
                  // is stateless and only ever returns the transient form.
                  flushedRef.current.add(r.messageId)
                  console.warn("[useXmtpConversation] verifier-rejected-final", {
                    messageId: r.messageId,
                    transientCount,
                  })
                  return
                }
              }

              if (deferCount > RECEIVER_DEFER_BUDGET) {
                flushedRef.current.add(r.messageId)
                console.warn("[useXmtpConversation] defer budget exhausted", {
                  messageId: r.messageId,
                  reason: result.reason,
                  deferCount,
                })
              }
            } finally {
              inflightRef.current.delete(r.messageId)
            }
          }),
      )
    },
    [],
  )

  const refresh = useCallback(async () => {
    const dm = dmRef.current
    if (!dm) {
      console.log("[useXmtpConversation] refresh skipped — no dm")
      return
    }
    try {
      await dm.sync()
      const decoded = (await dm.messages()) as DecodedMessageUnion<any>[]
      const manager = XmtpClientManager.getInstance()
      const myInboxId = manager.getState().inboxId
      const raws = decoded.map((m) => toRawMessage(m, myInboxId))
      raws.sort((a, b) => a.timestamp - b.timestamp)
      console.log("[useXmtpConversation] refresh", {
        dmId: (dm as any).id,
        peer: peerXmtpAddressRef.current,
        myInboxId,
        rawCount: decoded.length,
        kinds: raws.map((r) => `${r.kind}:${r.direction}`),
        contentTypeIds: decoded.map((m) => m.contentTypeId),
      })
      setState((s) => ({ ...s, messages: raws }))
      // Dispatch incoming payment-metadata messages into the receiver
      // pipeline. Fire-and-forget — the receiver's internal store mutex
      // serializes writes; its dedup-by-txHash defends against re-entry
      // across polls. We intentionally do NOT await this so the next
      // poll's refresh isn't blocked by a slow verifier.
      const peerAddress = peerXmtpAddressRef.current
      if (peerAddress) {
        void dispatchIncomingTransfers(raws, peerAddress)
      }
    } catch (err) {
      console.warn("[useXmtpConversation] refresh failed:", err)
    }
  }, [dispatchIncomingTransfers])

  // Open the DM whenever the peer identifier changes OR the XMTP manager
  // transitions to ready.
  useEffect(() => {
    if (!managerReady) return
    if (!normalizedTag && !directAddress) return
    void openDm().then(() => void refresh())
  }, [managerReady, normalizedTag, directAddress, openDm, refresh])

  // Polling loop — cheap placeholder until Unit 7+ wires real streaming.
  useEffect(() => {
    if (state.status !== "ready") return
    const interval = setInterval(() => void refresh(), REFRESH_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [state.status, refresh])

  const sendText = useCallback(async (body: string) => {
    const dm = dmRef.current
    if (!dm || !body.trim()) return null
    try {
      const messageId = await dm.send(body)
      await refresh()
      return messageId
    } catch (err) {
      console.warn("[useXmtpConversation] sendText failed:", err)
      return null
    }
  }, [refresh])

  const sendTransfer = useCallback(async (content: AztecSendTransferContent) => {
    const peerAddress = peerXmtpAddressRef.current
    if (!peerAddress) {
      console.warn("[useXmtpConversation] sendTransfer skipped — no peerAddress")
      return null
    }
    try {
      const manager = XmtpClientManager.getInstance()
      console.log("[useXmtpConversation] sendTransfer ->", { peerAddress, content })
      const messageId = await manager.sendTransfer(peerAddress, content)
      console.log("[useXmtpConversation] sendTransfer ok", { messageId })
      await refresh()
      return messageId
    } catch (err) {
      console.warn("[useXmtpConversation] sendTransfer failed:", err)
      return null
    }
  }, [refresh])

  return { state, refresh, sendText, sendTransfer }
}

// ────────────────────────────────────────────────────────────────────────────
// Internal helpers
// ────────────────────────────────────────────────────────────────────────────

function toRawMessage(
  m: DecodedMessage<any>,
  myInboxId: string | undefined,
): XmtpRawMessage {
  const timestamp = Math.floor(m.sentNs / 1_000_000)
  const direction: "incoming" | "outgoing" =
    myInboxId && m.senderInboxId === myInboxId ? "outgoing" : "incoming"

  if (m.contentTypeId === TEXT_CONTENT_TYPE_ID) {
    const body = typeof m.nativeContent.text === "string" ? m.nativeContent.text : ""
    return {
      kind: "text",
      messageId: m.id,
      timestamp,
      direction,
      body,
    }
  }

  if (m.contentTypeId === AZTEC_SEND_TRANSFER_TYPE_ID) {
    try {
      // DecodedMessage.content() uses the registered codec; we can also
      // decode directly off nativeContent.encoded if present. Prefer the
      // codec path for safety.
      const decoded = m.content() as AztecSendTransferContent
      return {
        kind: "payment-metadata",
        messageId: m.id,
        timestamp,
        direction,
        content: decoded,
      }
    } catch (err) {
      if (err instanceof CodecDecodeError) {
        return {
          kind: "unknown",
          messageId: m.id,
          timestamp,
          direction,
          contentTypeId: m.contentTypeId,
          fallbackText: m.fallback,
        }
      }
      console.warn("[useXmtpConversation] failed to decode payment metadata:", err)
      return {
        kind: "unknown",
        messageId: m.id,
        timestamp,
        direction,
        contentTypeId: m.contentTypeId,
        fallbackText: m.fallback,
      }
    }
  }

  // Anything else (reactions, attachments, future content types) falls
  // through as "unknown" — the rendering policy drops it.
  return {
    kind: "unknown",
    messageId: m.id,
    timestamp,
    direction,
    contentTypeId: m.contentTypeId,
    fallbackText: m.fallback,
  }
}
