// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import { formatUnits } from "viem"
import type { SipaProcessingState, SipaSweepBlocker } from "@obsidion/front-core/headless"
import processingReasonCopy from "./processingReason.copy"

export interface ProcessingCopy {
  headline: string
  funds?: string
  lines: string[]
  checkedAt?: number
  canCheckAgain: boolean
}

export function capacityAmount(atomic: bigint, decimals: number, symbol: string): string {
  const value = Number(formatUnits(atomic, decimals))
  return `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${symbol}`
}

function waitLabel(seconds: bigint): string {
  const minutes = Number((seconds + 59n) / 60n)
  if (minutes < 60) return `about ${Math.max(minutes, 1)} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `about ${hours} h ${rest} min` : `about ${hours} h`
}

const FUNDS_STAY = "Your money stays at your Ethereum deposit address."

const LAST_KNOWN: Record<SipaSweepBlocker["kind"], string> = {
  "capacity": "Network capacity was insufficient when last checked",
  "ceiling":
    "The last reading showed this deposit is larger than the network's total deposit capacity",
  "operation-cap": "This deposit is larger than the network can process in one deposit",
}

const isBlockerKind = (kind: SipaProcessingState["reason"]["kind"]) =>
  kind === "capacity" || kind === "ceiling" || kind === "operation-cap"

export function processingCopy(state: SipaProcessingState, symbol: string): ProcessingCopy {
  const copy = reasonCopy(state, symbol)
  const { blocker } = state
  if (blocker && !isBlockerKind(state.reason.kind)) {
    copy.lines.push(
      `${LAST_KNOWN[blocker.kind]}, so finishing it yourself stays unavailable${
        blocker.kind === "capacity" ? " until a new reading shows enough" : ""
      }.`,
    )
  }
  return copy
}

export function heldDepositLine(state: SipaProcessingState | undefined): string | undefined {
  if (!state?.blocker) return undefined
  return isBlockerKind(state.reason.kind)
    ? `${processingReasonCopy[state.reason.kind].headline}.`
    : `${LAST_KNOWN[state.blocker.kind]}.`
}

function reasonCopy(state: SipaProcessingState, symbol: string): ProcessingCopy {
  const { reason } = state
  const headline = processingReasonCopy[reason.kind].headline
  const amount = (atomic: bigint, decimals: number) => capacityAmount(atomic, decimals, symbol)
  switch (reason.kind) {
    case "capacity": {
      const need =
        reason.requiredAtomic === undefined
          ? "No network capacity is available now."
          : `This deposit needs ${amount(reason.requiredAtomic, reason.decimals)}; ${amount(
              reason.availableAtomic,
              reason.decimals,
            )} of network capacity is available now.`
      const refill =
        reason.refill.status === "none"
          ? ["No automatic refill is configured."]
          : reason.refill.status === "estimate"
          ? [`Estimated capacity in ${waitLabel(reason.refill.seconds)}, if no one else uses it.`]
          : []
      return {
        headline,
        funds: FUNDS_STAY,
        lines: [need, ...refill, "When capacity is available you can finish it yourself."],
        checkedAt: reason.observedAt,
        canCheckAgain: true,
      }
    }
    case "ceiling":
      return {
        headline,
        lines: [
          `This deposit needs ${amount(
            reason.requiredAtomic,
            reason.decimals,
          )}, more than the network's total deposit capacity of ${amount(
            reason.ceilingAtomic,
            reason.decimals,
          )}. Waiting won't change this.`,
        ],
        funds: `${FUNDS_STAY} Only a recovery can move it.`,
        checkedAt: reason.observedAt,
        canCheckAgain: false,
      }
    case "operation-cap":
      return {
        headline,
        lines: [
          "This deposit is larger than the network can process in one deposit. Waiting won't change this.",
        ],
        funds: `${FUNDS_STAY} Only a recovery can move it.`,
        canCheckAgain: false,
      }
    case "processing":
      return {
        headline,
        funds: FUNDS_STAY,
        lines: ["Capacity is currently sufficient; your deposit is still awaiting processing."],
        checkedAt: reason.observedAt,
        canCheckAgain: true,
      }
    case "checking":
      return {
        headline,
        lines: ["Checking network capacity for this deposit."],
        canCheckAgain: false,
      }
    case "unavailable":
      switch (reason.cause) {
        case "amount-unknown":
          return {
            headline,
            lines: [
              `${amount(
                reason.availableAtomic,
                reason.decimals,
              )} of network capacity is available now. The wallet can't tell how much of this deposit the network would credit, so it can't tell whether it fits.`,
            ],
            funds: FUNDS_STAY,
            checkedAt: reason.observedAt,
            canCheckAgain: true,
          }
        case "capacity-unread":
          return {
            headline,
            lines: [
              "Network capacity could not be checked, so the wallet could not determine why processing is delayed.",
              ...(reason.last
                ? [
                    `The last reading showed ${amount(
                      reason.last.availableAtomic,
                      reason.last.decimals,
                    )} available. It may have changed since.`,
                  ]
                : []),
            ],
            funds: FUNDS_STAY,
            checkedAt: reason.last?.observedAt,
            canCheckAgain: true,
          }
        case "portal-unknown":
          return {
            headline,
            funds: FUNDS_STAY,
            lines: ["The wallet could not determine why processing is delayed."],
            canCheckAgain: true,
          }
      }
  }
}
