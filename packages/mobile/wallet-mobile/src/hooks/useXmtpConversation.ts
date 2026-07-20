/**
 * useXmtpConversation — React hook that owns an XMTP DM with a peer
 * identified by their Aztec tag.
 *
 * Responsibilities:
 *   - Open (or find) a DM with a peer given directly by XMTP address.
 *     Tag-initiated DMs are disabled — `xmtpAddress` has no on-chain source
 *     after the ens-gateway cutover; the tag→inbox mapping returns with
 *     the future XMTP workstream.
 *   - Expose decoded messages as a raw `XmtpRawMessage[]` (verification +
 *     rendering policy live upstream — the consuming screen owns the PXE
 *     context needed for verification)
 *   - Provide `sendTransfer` helpers bound to the DM
 *   - Refresh the open conversation on a light interval so the chat view stays
 *     current. This is the per-DM *view* refresh, separate from the app-wide
 *     receive-path ingestion (XmtpInboxReceiverDriver, which is stream-fed).
 *
 * Degrades silently when the registry can't resolve, the client isn't
 * ready yet, or the peer isn't reachable over XMTP. The hook never throws
 * — consumers read `state.status` + `state.error` for diagnostics.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Alert } from "react-native"

import { CodecDecodeError, type AztecSendTransferContent } from "@obsidion/sdk"

import { normalizeTag } from "@obsidion/front-core"
import type { Dm } from "@xmtp/react-native-sdk"
import type { DecodedMessage, DecodedMessageUnion } from "@xmtp/react-native-sdk"

import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { logger } from "@obsidion/front-core"

const TEXT_CONTENT_TYPE_ID = "xmtp.org/text:1.0"
const AZTEC_SEND_TRANSFER_TYPE_ID = "obsidion.xyz/aztec-send-transfer:2.0"

const REFRESH_INTERVAL_MS = 5_000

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
  sendTransfer: (content: AztecSendTransferContent) => Promise<string | null>
}

export interface UseXmtpConversationParams {
  /** Aztec tag of the peer. Tag-initiated DMs are currently disabled (see
   *  `openDm`) — `xmtpAddress` has no on-chain source post-cutover. */
  peerAztecTag?: string
  /**
   * XMTP Ethereum address of the peer. When provided without a tag (e.g.
   * inbound Requests from non-Obsidion senders), the DM is opened directly
   * and no forward resolve is attempted.
   */
  peerXmtpAddress?: string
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

  // Track XMTP manager readiness so the open-DM effect waits for a warm
  // client. Without this, opening a chat before XmtpClientManager.bootstrap
  // completes leaves the hook in `status: "failed"` permanently because no
  // dependency ever changes to retrigger openDm.
  const [managerReady, setManagerReady] = useState(() => XmtpClientManager.getInstance().isReady())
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
      const xmtpAddress: string | undefined = directAddress

      if (!xmtpAddress && normalizedTag) {
        // Tag-initiated DMs are disabled: `xmtpAddress` has no on-chain source
        // after the ens-gateway cutover, so a tag can no longer resolve a
        // peer inbox. Steer the user instead of failing silently; the tag→inbox
        // mapping returns with the future XMTP workstream. Address-initiated
        // DMs (directAddress) are unaffected.
        Alert.alert("Coming soon", "Messaging by tag isn't available yet")
        setState((s) => ({
          ...s,
          status: "failed",
          error: "messaging by tag unavailable",
        }))
        return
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
  }, [normalizedTag, directAddress])

  const refresh = useCallback(async () => {
    const dm = dmRef.current
    if (!dm) {
      logger.log("[useXmtpConversation] refresh skipped — no dm")
      return
    }
    try {
      await dm.sync()
      const decoded = (await dm.messages()) as DecodedMessageUnion<any>[]
      const manager = XmtpClientManager.getInstance()
      const myInboxId = manager.getState().inboxId
      const raws = decoded.map((m) => toRawMessage(m, myInboxId))
      raws.sort((a, b) => a.timestamp - b.timestamp)
      logger.log("[useXmtpConversation] refresh", {
        dmId: (dm as any).id,
        peer: peerXmtpAddressRef.current,
        myInboxId,
        rawCount: decoded.length,
        kinds: raws.map((r) => `${r.kind}:${r.direction}`),
        contentTypeIds: decoded.map((m) => m.contentTypeId),
      })
      setState((s) => ({ ...s, messages: raws }))
    } catch (err) {
      logger.warn("[useXmtpConversation] refresh failed:", err)
    }
  }, [])

  // Open the DM whenever the peer identifier changes OR the XMTP manager
  // transitions to ready.
  useEffect(() => {
    if (!managerReady) return
    if (!normalizedTag && !directAddress) return
    void openDm().then(() => void refresh())
  }, [managerReady, normalizedTag, directAddress, openDm, refresh])

  // Chat-view refresh loop: re-read the open DM on a light interval so the
  // visible conversation stays current. Independent of the receive-path
  // streaming driver, which ingests transfers app-wide.
  useEffect(() => {
    if (state.status !== "ready") return
    const interval = setInterval(() => void refresh(), REFRESH_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [state.status, refresh])

  const sendTransfer = useCallback(
    async (content: AztecSendTransferContent) => {
      const peerAddress = peerXmtpAddressRef.current
      if (!peerAddress) {
        logger.warn("[useXmtpConversation] sendTransfer skipped — no peerAddress")
        return null
      }
      try {
        const manager = XmtpClientManager.getInstance()
        logger.log("[useXmtpConversation] sendTransfer ->", { peerAddress, content })
        const messageId = await manager.sendTransfer(peerAddress, content)
        logger.log("[useXmtpConversation] sendTransfer ok", { messageId })
        await refresh()
        return messageId
      } catch (err) {
        logger.warn("[useXmtpConversation] sendTransfer failed:", err)
        return null
      }
    },
    [refresh],
  )

  return { state, refresh, sendTransfer }
}

// ────────────────────────────────────────────────────────────────────────────
// Internal helpers
// ────────────────────────────────────────────────────────────────────────────

function toRawMessage(m: DecodedMessage<any>, myInboxId: string | undefined): XmtpRawMessage {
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
      logger.warn("[useXmtpConversation] failed to decode payment metadata:", err)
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
