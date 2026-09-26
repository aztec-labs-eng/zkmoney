import {
  allowanceBlocksSponsoredAction,
  allowanceRenewalWaitSeconds,
  type AllowanceSnapshot,
  type SponsoredAllowanceState,
} from "@obsidion/front-core"

export const ALLOWANCE_TITLE = "Sponsored transactions available"

export const ALLOWANCE_SCOPE =
  "zk.money pays the network fee for sends, payment links, deposits and withdrawals. They share " +
  "this allowance. It counts transactions, not their value. Deposit and withdrawal limits are " +
  "separate."

export type AllowanceViewState =
  | SponsoredAllowanceState["kind"]
  | "signed-out"
  | "loading"
  | "unavailable"

export interface AllowanceView {
  state: AllowanceViewState
  /** The count shown beside the title, or what stands in for it. */
  value: string
  /** What happens next, in one or two sentences. */
  status: string
  tone: "normal" | "warning"
  /** The read failed; offer a retry. */
  retry: boolean
}

/** "about 3 h 20 min", rounded up to the minute. */
export function formatWait(seconds: number): string {
  if (seconds < 60) return "less than 1 min"
  const minutes = Math.ceil(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `about ${minutes} min`
  return rest === 0 ? `about ${hours} h` : `about ${hours} h ${rest} min`
}

/** A refill period as a plain duration: "24 hours", "7 days". */
export function formatPeriod(seconds: number): string {
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
  if (seconds % 86_400 === 0 && seconds > 86_400) return unit(seconds / 86_400, "day")
  if (seconds % 3_600 === 0) return unit(seconds / 3_600, "hour")
  if (seconds % 60 === 0) return unit(seconds / 60, "minute")
  return unit(seconds, "second")
}

export function allowanceView(snapshot: AllowanceSnapshot, nowMs: number): AllowanceView {
  switch (snapshot.status) {
    case "signed-out":
    case "loading":
      return view(snapshot.status, "Checking…", "Checking your sponsored transactions.")
    case "unavailable":
      return {
        ...view("unavailable", "Unavailable", "We couldn't check your sponsored transactions."),
        retry: true,
      }
  }
  const { state, read, observedAtMs } = snapshot
  const period = formatPeriod(read.allowance.refillPeriod)
  switch (state.kind) {
    case "not-subscribed":
      return view(
        state.kind,
        "Not started",
        `Your first sponsored transaction starts an allowance of ${state.maxTx}. ` +
          (state.renews
            ? `Once it is used up, a new one becomes available ${period} after it started.`
            : "It does not renew."),
      )
    case "available":
      return view(
        state.kind,
        String(state.available),
        state.renews
          ? `Once these are used up, a new allowance becomes available ${period} after this one started.`
          : "This allowance does not renew.",
      )
    case "renews-on-next-action":
      return view(
        state.kind,
        String(state.available),
        "Your next sponsored transaction starts a new allowance.",
      )
    case "exhausted": {
      const wait = allowanceRenewalWaitSeconds(state, observedAtMs, nowMs)
      return {
        ...view(
          state.kind,
          "0",
          wait > 0
            ? `Next allowance eligible in ${formatWait(wait)}.`
            : "Checking for your next allowance…",
        ),
        tone: "warning",
      }
    }
    case "exhausted-renewal-unknown":
      return view(
        state.kind,
        "0",
        "Renewal time unavailable. Your next sponsored transaction may start a new allowance.",
      )
    case "does-not-renew":
      return { ...view(state.kind, "0", "This allowance does not renew."), tone: "warning" }
  }
}

/**
 * Why a sponsored action cannot be sent, when the allowance proves it; undefined otherwise. A read
 * that failed, cannot confirm the renewal, or is being replaced by a new read blocks nothing: the
 * chain decides.
 */
export function sponsoredActionBlock(
  snapshot: AllowanceSnapshot,
  nowMs: number,
): string | undefined {
  if (
    snapshot.status !== "ready" ||
    snapshot.refreshing ||
    !allowanceBlocksSponsoredAction(snapshot.state)
  )
    return undefined
  const { status } = allowanceView(snapshot, nowMs)
  return snapshot.state.kind === "does-not-renew"
    ? `No sponsored transactions left. ${status}`
    : `No sponsored transactions left. ${status} You can send this once a new allowance is available.`
}

function view(state: AllowanceViewState, value: string, status: string): AllowanceView {
  return { state, value, status, tone: "normal", retry: false }
}
