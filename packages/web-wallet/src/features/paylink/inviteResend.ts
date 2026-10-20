/**
 * Sending and resending an invitation, shared by the pot draft and the group roster because both
 * ride the same invite rail.
 *
 * A delivery that reported "sent" can still not reach somebody, so the action is offered to anyone
 * still outstanding rather than only after a reported failure. A known failure keeps its own louder
 * treatment, since that is stronger information than silence. A member who has already joined is
 * never offered it: resending to somebody who is in is noise.
 *
 * A resend re-announces the invite that already exists — same request id, same draft or group — so
 * nothing on the recipient's side is ever doubled. The row write is `addIfAbsent`; only the
 * announce is repeated.
 */
import { useCallback, useEffect, useRef, useState } from "react"
import type { AnnounceRequestInput, RequestBroadcaster } from "@obsidion/front-core"
import { buildPaymentRequest } from "@obsidion/sdk"
import type { sendOrQueue } from "../group/messageOutbox"

/**
 * Why an announce did not land. `unreachable` is the stale-binding case: the member's tag publishes
 * no messaging address, so there is nowhere to send and resending will not help until they
 * republish. `queued` waits in the outbox until this tab's messaging starts.
 */
export type InviteFailure = "unreachable" | "failed" | "queued"

export interface InviteDelivery {
  delivered: boolean
  reason?: InviteFailure
}

export interface InviteRail {
  /** Null until this tab's messaging has started. */
  broadcaster: Pick<RequestBroadcaster, "announce"> | null
  resolveXmtpAddress(tag: string): Promise<string | null>
  /** Holds a message made before messaging started, and sends it once it has. */
  sendOrQueue: typeof sendOrQueue
}

/** Announce an invite, or the pot it led to, to one member. Never throws. */
export async function announceToMember(
  rail: InviteRail,
  tag: string,
  request: Omit<AnnounceRequestInput, "recipientXmtpAddress">,
): Promise<InviteDelivery> {
  try {
    if (!rail.broadcaster) {
      const [queued] = await rail.sendOrQueue(
        request.requestId,
        [tag],
        buildPaymentRequest(request),
      )
      return queued?.delivered ? { delivered: true } : { delivered: false, reason: "queued" }
    }
    const xmtpAddress = await rail.resolveXmtpAddress(tag)
    if (!xmtpAddress) return { delivered: false, reason: "unreachable" }
    const result = await rail.broadcaster.announce({
      recipientXmtpAddress: xmtpAddress,
      ...request,
    })
    return result.status === "sent" ? { delivered: true } : { delivered: false, reason: "failed" }
  } catch {
    return { delivered: false, reason: "failed" }
  }
}

/** How long the action stays disabled after a resend, so an impatient second tap cannot double it. */
export const RESEND_COOLDOWN_MS = 10_000

export type ResendState = "idle" | "sending" | "sent"

export interface InviteRowState {
  /** What the row says about where this member stands. */
  label: string
  tone?: "pink"
  /** Whether to offer the action at all. */
  canResend: boolean
  resendLabel: string
  resendDisabled: boolean
}

/** The status text for a member who has not joined, given what the last announce reported. */
function outstandingLabel(
  delivery: InviteDelivery | undefined,
  joinLabel: string,
): { label: string; tone?: "pink" } {
  if (delivery?.reason === "unreachable") return { label: "No messaging address", tone: "pink" }
  if (delivery?.reason === "queued") return { label: "Sends when messaging starts" }
  if (delivery && !delivery.delivered) return { label: "Not delivered", tone: "pink" }
  return { label: joinLabel }
}

/** One member's row in a waiting roster: where they stand, and whether they can be nudged. */
export function inviteRowState(input: {
  joined: boolean
  /** What the row says when there is nothing wrong, e.g. "Invited" or "Joined ✓". */
  joinLabel: string
  delivery?: InviteDelivery
  resend: ResendState
}): InviteRowState {
  if (input.joined) {
    return {
      label: input.joinLabel,
      canResend: false,
      resendLabel: "Resend",
      resendDisabled: true,
    }
  }
  const { label, tone } = outstandingLabel(input.delivery, input.joinLabel)
  return {
    label,
    ...(tone ? { tone } : {}),
    canResend: true,
    resendLabel:
      input.resend === "sending" ? "Sending" : input.resend === "sent" ? "Sent" : "Resend",
    resendDisabled: input.resend !== "idle",
  }
}

export interface InviteResend {
  stateFor(tag: string): ResendState
  /** Run one resend under the in-session guard. Re-entry while it is not idle is a no-op. */
  run(tag: string, send: () => Promise<void>): Promise<void>
}

/** Per-member resend state with the cooldown, scoped to this mount. */
export function useInviteResend(): InviteResend {
  const [states, setStates] = useState<Record<string, ResendState>>({})
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])
  const current = useRef(states)
  current.current = states

  useEffect(() => {
    const pending = timers.current
    return () => pending.forEach(clearTimeout)
  }, [])

  const stateFor = useCallback((tag: string): ResendState => states[tag] ?? "idle", [states])

  const run = useCallback(async (tag: string, send: () => Promise<void>) => {
    if ((current.current[tag] ?? "idle") !== "idle") return
    current.current = { ...current.current, [tag]: "sending" }
    setStates(current.current)
    try {
      await send()
    } finally {
      current.current = { ...current.current, [tag]: "sent" }
      setStates(current.current)
      timers.current.push(
        setTimeout(() => {
          setStates((prev) => {
            const next = { ...prev }
            delete next[tag]
            current.current = next
            return next
          })
        }, RESEND_COOLDOWN_MS),
      )
    }
  }, [])

  return { stateFor, run }
}
