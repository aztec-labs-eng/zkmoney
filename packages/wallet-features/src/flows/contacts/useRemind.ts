import { remindedRecently } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useCallback, useRef, useState } from "react"
import { remindState, without, type RemindState } from "../../contacts/remind"
import type { ContactSession } from "./contactPay"
import { remindRequestById } from "./requestActions"

/**
 * Remind on outgoing requests: one send at a time per request, then none for 12 hours. `demo`: the
 * page mounts no XMTP.
 */
export function useRemind(
  session: Pick<
    ContactSession,
    "requests" | "page" | "identity" | "wallet" | "network" | "xmtpClient"
  >,
  tokenAddress?: string,
  demo = false,
) {
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set())
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set())
  // Covers the moment before the stored row's `remindedAt` reaches the caller.
  const [sentAt, setSentAt] = useState<ReadonlyMap<string, number>>(new Map())
  const inFlight = useRef(new Set<string>())
  const now = useStore(session.page.wallClock)

  const remind = useCallback(
    (id: string) => {
      if (inFlight.current.has(id)) return
      inFlight.current.add(id)
      setSending((s) => new Set(s).add(id))
      setFailed((s) => without(s, id))
      // Demo mounts no XMTP; the reminder is acknowledged without a delivery.
      const reminded = demo
        ? session.requests.markReminded(id, session.page.now()).then(() => true)
        : remindRequestById(session, id, session.identity.get().value?.handle, tokenAddress)
      void reminded
        .catch((err) => {
          console.warn("[remind] failed:", err)
          return false
        })
        .then((ok) => {
          inFlight.current.delete(id)
          setSending((s) => without(s, id))
          if (ok) setSentAt((m) => new Map(m).set(id, session.page.now()))
          else setFailed((s) => new Set(s).add(id))
        })
    },
    [session, tokenAddress, demo],
  )

  const stateOf = useCallback(
    (id: string, remindedAt?: number): RemindState => {
      const last = Math.max(remindedAt ?? 0, sentAt.get(id) ?? 0) || undefined
      return remindState(id, { sending, failed }, remindedRecently(last, now))
    },
    [sending, sentAt, failed, now],
  )

  return { remind, stateOf }
}
