/**
 * useXmtpInbox — list XMTP DMs split into Accepted / Requests buckets based
 * on per-conversation consent state. Reuses the 5-second polling cadence
 * already in place for `useXmtpConversation`; live streaming is a separate
 * follow-up.
 *
 * Bucket rules:
 *   consentState === "allowed" → Accepted
 *   consentState === "unknown" → Requests
 *   consentState === "denied"  → hidden
 *
 * Each row carries enough to render a summary and tap through to Contact
 * Payment History: peer XMTP address, last message preview + timestamp,
 * and the raw Conversation so Accept / Block can call updateConsent.
 */

import { useCallback, useEffect, useRef, useState } from "react"

import type { ConsentState, Conversation } from "@xmtp/react-native-sdk"

import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import {
  EnsGatewayXmtpClient,
  type XmtpPeerRecord,
} from "../backend/xmtp/EnsGatewayXmtpClient"
import { ENS_GATEWAY_URL, ROLLUP_ID } from "../config"

const REFRESH_INTERVAL_MS = 5_000

export interface InboxConversation {
  conversationId: string
  peerInboxId: string | null
  peerXmtpAddress: string | null
  /** Peer label resolved via ens-gateway; null while still loading. */
  peerRecord: XmtpPeerRecord | null
  lastMessagePreview: string | null
  lastMessageTimestamp: number | null
  unread: boolean
  /**
   * Whether the current installation is an active member (R7). False for a
   * just-restored conversation that is read-only until a participant
   * reactivates it — drives the inbox read-only indicator.
   */
  isActive: boolean
  /** Retain the SDK object so Accept/Block can invoke updateConsent. */
  conversation: Conversation<any>
}

export interface UseXmtpInboxState {
  status: "idle" | "loading" | "ready" | "error"
  accepted: InboxConversation[]
  requests: InboxConversation[]
  error?: string
}

export interface UseXmtpInboxApi {
  state: UseXmtpInboxState
  refresh: () => Promise<void>
  accept: (conversationId: string) => Promise<void>
  block: (conversationId: string) => Promise<void>
  unreadRequestCount: number
}

export function useXmtpInbox(): UseXmtpInboxApi {
  const [state, setState] = useState<UseXmtpInboxState>({
    status: "idle",
    accepted: [],
    requests: [],
  })
  const conversationsRef = useRef<Map<string, Conversation<any>>>(new Map())
  const clientRef = useRef(new EnsGatewayXmtpClient(ENS_GATEWAY_URL))

  const refresh = useCallback(async () => {
    const manager = XmtpClientManager.getInstance()
    if (!manager.isReady()) return

    setState((s) => (s.status === "idle" ? { ...s, status: "loading" } : s))

    try {
      const conversations = await manager.listConversations()
      const summaries = await Promise.all(
        conversations.map((c) => summarize(c, manager, clientRef.current)),
      )
      const visible = summaries.filter((s) => s !== null) as Array<{
        summary: InboxConversation
        consent: ConsentState
      }>

      const accepted: InboxConversation[] = []
      const requests: InboxConversation[] = []
      const nextMap = new Map<string, Conversation<any>>()

      for (const { summary, consent } of visible) {
        nextMap.set(summary.conversationId, summary.conversation)
        if (consent === "allowed") accepted.push(summary)
        else if (consent === "unknown") requests.push(summary)
        // "denied" is filtered out entirely
      }

      accepted.sort(byTimestampDesc)
      requests.sort(byTimestampDesc)
      conversationsRef.current = nextMap

      setState({ status: "ready", accepted, requests })
    } catch (err) {
      console.warn("[useXmtpInbox] refresh failed:", err)
      setState((s) => ({
        ...s,
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      }))
    }
  }, [])

  useEffect(() => {
    void refresh()
    const interval = setInterval(() => void refresh(), REFRESH_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [refresh])

  const setConsent = useCallback(
    async (conversationId: string, nextState: ConsentState) => {
      const conversation = conversationsRef.current.get(conversationId)
      if (!conversation) return
      const manager = XmtpClientManager.getInstance()
      await manager.updateConsent(conversation, nextState)
      await refresh()
    },
    [refresh],
  )

  const accept = useCallback(
    (conversationId: string) => setConsent(conversationId, "allowed" as ConsentState),
    [setConsent],
  )
  const block = useCallback(
    (conversationId: string) => setConsent(conversationId, "denied" as ConsentState),
    [setConsent],
  )

  return {
    state,
    refresh,
    accept,
    block,
    unreadRequestCount: state.requests.filter((r) => r.unread).length,
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Internals
// ────────────────────────────────────────────────────────────────────────────

async function summarize(
  conversation: Conversation<any>,
  manager: XmtpClientManager,
  ensClient: EnsGatewayXmtpClient,
): Promise<{ summary: InboxConversation; consent: ConsentState } | null> {
  const asAny = conversation as unknown as {
    id?: string
    topic?: string
    consentState?: () => Promise<ConsentState>
    lastMessage?: () => Promise<any>
    isActive?: () => boolean | Promise<boolean>
  }
  const conversationId = asAny.id ?? asAny.topic
  if (!conversationId) return null

  let consent: ConsentState = "unknown" as ConsentState
  try {
    consent = (await asAny.consentState?.()) ?? ("unknown" as ConsentState)
  } catch (err) {
    console.warn("[useXmtpInbox] consentState failed:", err)
  }

  const peerXmtpAddress = await manager.getDmPeerAddress(conversation)
  const peerRecord = peerXmtpAddress
    ? await ensClient.resolveByXmtpAddress(peerXmtpAddress, ROLLUP_ID).catch(() => null)
    : null

  let lastMessagePreview: string | null = null
  let lastMessageTimestamp: number | null = null
  let unread = false
  try {
    const last = await asAny.lastMessage?.()
    if (last) {
      lastMessagePreview = typeof last.fallback === "string" ? last.fallback : null
      if (typeof last.sentNs === "number") {
        lastMessageTimestamp = Math.floor(last.sentNs / 1_000_000)
      }
      // `delivered` / `read` flags aren't uniformly exposed in the RN SDK; leave
      // unread heuristic to the UI for now.
      unread = false
    }
  } catch (err) {
    console.warn("[useXmtpInbox] lastMessage failed:", err)
  }

  const peerInboxId = await (async () => {
    const dmAny = conversation as unknown as { peerInboxId?: () => Promise<string> }
    if (typeof dmAny.peerInboxId !== "function") return null
    try {
      return await dmAny.peerInboxId()
    } catch {
      return null
    }
  })()

  // R7: inactive conversations (e.g. just restored, read-only until a
  // participant reactivates them) drive the inbox read-only indicator.
  // Defensive default: active when the SDK fork lacks isActive or it throws.
  let isActive = true
  try {
    if (typeof asAny.isActive === "function") isActive = await asAny.isActive()
  } catch (err) {
    console.warn("[useXmtpInbox] isActive failed:", err)
  }

  return {
    summary: {
      conversationId,
      peerInboxId,
      peerXmtpAddress,
      peerRecord,
      lastMessagePreview,
      lastMessageTimestamp,
      unread,
      isActive,
      conversation,
    },
    consent,
  }
}

function byTimestampDesc(a: InboxConversation, b: InboxConversation): number {
  return (b.lastMessageTimestamp ?? 0) - (a.lastMessageTimestamp ?? 0)
}
