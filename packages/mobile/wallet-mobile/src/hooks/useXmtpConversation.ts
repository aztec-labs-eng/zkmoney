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
  AztecSendTransferCodec,
  CodecDecodeError,
  type AztecSendTransferContent,
} from "@obsidion/sdk"

import { normalizeTag, useAztecContext } from "@obsidion/front-core"
import type { Dm } from "@xmtp/react-native-sdk"
import type { DecodedMessage, DecodedMessageUnion } from "@xmtp/react-native-sdk"

import { TagService } from "@obsidion/front-core"

import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { ENS_GATEWAY_URL } from "../config"

const TEXT_CONTENT_TYPE_ID = "xmtp.org/text:1.0"
const AZTEC_SEND_TRANSFER_TYPE_ID = "obsidion.xyz/aztec-send-transfer:1.1"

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
  const codecRef = useRef(new AztecSendTransferCodec())
  const peerXmtpAddressRef = useRef<string | undefined>(undefined)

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
      const raws = decoded.map((m) => toRawMessage(m, myInboxId, codecRef.current))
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
    } catch (err) {
      console.warn("[useXmtpConversation] refresh failed:", err)
    }
  }, [])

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
  codec: AztecSendTransferCodec,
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
