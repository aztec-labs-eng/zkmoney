import type { UnstakeLeg, UnstakeTrancheState } from "@obsidion/front-core"
import type { Address } from "viem"
import { usdAtomic } from "../../ui/format"
import type { UnstakeView } from "./unstakeGateway"

/** After this long without its deposit, a now part shows as slow and offers a retry. */
export const UNSTAKE_SLOW_MS = 60 * 60_000
/** A finished line stays on the card this long. */
const DONE_SHOWN_MS = 24 * 60 * 60_000

/** The least days a queued part waits: the exit delay read from chain, rounded up, plus a day. */
export const unstakeWaitDays = (exitDelaySeconds: bigint): number =>
  Math.ceil(Number(exitDelaySeconds) / 86_400) + 1

/** "at least 3 days", or a vaguer form until the delay is read. */
export const waitCopy = (days: number | undefined): string =>
  days === undefined ? "a few days" : `at least ${days} days`

export interface UnstakeLine {
  key: string
  text: string
  tone?: "warning"
  /** Offers "Try again", at the same UserOp nonce. */
  retry?: boolean
}

const deposited = (leg: UnstakeLeg) => leg.deposits.reduce((sum, d) => sum + BigInt(d.amount), 0n)

/** One line for each part of an unstake that the user should see now. */
export function unstakeLines(
  view: UnstakeView,
  now = Date.now(),
  waitDays?: number,
): UnstakeLine[] {
  const { record, tranches } = view
  const lines: UnstakeLine[] = []
  const [runner, ...queued] = record.legs
  if (!runner) return lines
  const age = now - record.startTime
  const key = (suffix: string) => `${record.id}:${suffix}`

  if (record.phase === "sending") {
    lines.push({ key: key("run"), text: "Sending… keep this tab open" })
  } else if (record.phase === "failed") {
    if (record.failure !== "replaced" || !record.legs.some((l) => l.settled))
      lines.push({
        key: key("run"),
        text:
          record.failure === "replaced"
            ? "Replaced by your new attempt, or didn't go through. Your stake is unchanged; no fee was taken."
            : "Didn't go through — your stake is unchanged.",
        tone: "warning",
      })
  } else if (runner.kind === "now") {
    if (runner.settled) {
      if (age < DONE_SHOWN_MS)
        lines.push({
          key: key("run"),
          text: `${usdAtomic(deposited(runner))} added to your balance`,
        })
    } else if (runner.deposits.length > 0) {
      lines.push({ key: key("run"), text: "On its way to your balance" })
    } else if (age > UNSTAKE_SLOW_MS) {
      lines.push({
        key: key("run"),
        text: "Taking longer than usual.",
        tone: "warning",
        retry: true,
      })
    } else {
      lines.push({
        key: key("run"),
        text: `Unstaking ${usdAtomic(BigInt(runner.quotedDai))} · usually under an hour`,
      })
    }
  } else if (!runner.settled && record.phase === "sent") {
    lines.push({ key: key("run"), text: "Joining the queue · about 40 min" })
  }

  if (record.phase === "failed" || record.phase === "sending") return lines
  queued.forEach((leg, index) => {
    const state: UnstakeTrancheState | undefined = tranches.get(leg.escrow as Address)
    const part = queued.length > 1 ? ` (part ${index + 1} of ${queued.length})` : ""
    if (leg.settled || state?.state === "done") {
      if (age < DONE_SHOWN_MS)
        lines.push({
          key: key(`q${index}`),
          text: `${usdAtomic(deposited(leg))} added to your balance${part}`,
        })
      return
    }
    if (leg.deposits.length > 0) {
      lines.push({ key: key(`q${index}`), text: `On its way to your balance${part}` })
    } else if (state?.state === "paying") {
      lines.push({
        key: key(`q${index}`),
        text: `Your AZTEC is being sold and sent to your balance${part}`,
      })
    } else {
      const ahead =
        state?.state === "waiting" && state.ahead > 0 ? ` · ${state.ahead} ahead of you` : ""
      lines.push({
        key: key(`q${index}`),
        text: `Waiting for a validator to exit · ${waitCopy(waitDays)}${ahead}${part}`,
      })
    }
  })
  return lines
}
