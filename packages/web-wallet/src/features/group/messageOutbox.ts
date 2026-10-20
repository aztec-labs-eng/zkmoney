/**
 * This wallet's outbox of signed group and pot messages, and what empties it: messaging becoming
 * ready in this tab, and a timer while the tab is visible. Resending is a message, never a
 * transaction or a passkey prompt, so it runs in the background.
 */
import { useEffect, useState } from "react"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"
import { MessageOutbox, type OutboxDelivery, type OutboxRoute } from "@obsidion/front-core"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import {
  getXmtpSender,
  getXmtpUiState,
  replayParkedRequests,
  subscribeXmtpUiState,
} from "../../platform/xmtp/xmtpLifecycle"
import { resolveXmtpAddress } from "../contacts/requestActions"

export const OUTBOX_FLUSH_MS = 60_000
/** Parked messages re-resolve their sender's tag, so they run less often. */
export const PARKED_REPLAY_MS = 180_000

export const messageOutbox = new MessageOutbox(webStorage)

const route = (): OutboxRoute => ({ sender: getXmtpSender(), resolveAddress: resolveXmtpAddress })

/** Send to each member, queued for whoever it misses. `ref` is the entry's signature. */
export function sendOrQueue(
  ref: string,
  tags: string[],
  content: AztecPaymentRequestContent,
): Promise<OutboxDelivery[]> {
  return messageOutbox.send(route(), ref, tags, content)
}

export function flushMessageOutbox(): Promise<number> {
  return messageOutbox.flush(route())
}

/** Flushes once this tab leads messaging and on a timer while visible. Returns stop. */
export function startOutboxFlusher(): () => void {
  const flush = () => {
    if (getXmtpUiState() === "leader") void flushMessageOutbox()
  }
  const visible = () => document.visibilityState === "visible"
  const timers = [
    setInterval(() => visible() && flush(), OUTBOX_FLUSH_MS),
    setInterval(() => visible() && void replayParkedRequests(), PARKED_REPLAY_MS),
  ]
  const stop = subscribeXmtpUiState(flush)
  flush()
  return () => {
    stop()
    timers.forEach(clearInterval)
  }
}

/** Signatures of this wallet's entries some member has not received yet. */
export function useUndelivered(): ReadonlySet<string> {
  const [refs, setRefs] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    let live = true
    const load = () =>
      void messageOutbox
        .pendingRefs()
        .then((next) => live && setRefs(next))
        .catch(() => undefined)
    load()
    const stop = messageOutbox.subscribe(load)
    return () => {
      live = false
      stop()
    }
  }, [])
  return refs
}
