import { isUnfundedSipaDeposit, type SipaDeposit } from "../../../engine/deposits/sipaDeposits"
import { isStuckSweep } from "./sipaStuck"

interface Observed {
  decimals: number
  observedAt: number
}

export type SipaRefill =
  | { status: "none" }
  | { status: "unknown" }
  | { status: "estimate"; seconds: bigint }

export type SipaProcessingReason =
  | ({
      kind: "capacity"
      requiredAtomic?: bigint
      availableAtomic: bigint
      refill: SipaRefill
    } & Observed)
  | ({ kind: "ceiling"; requiredAtomic: bigint; ceilingAtomic: bigint } & Observed)
  | { kind: "operation-cap"; observedAt: number }
  | ({ kind: "processing"; availableAtomic: bigint } & Observed)
  | { kind: "checking" }
  | ({ kind: "unavailable"; cause: "amount-unknown"; availableAtomic: bigint } & Observed)
  | {
      kind: "unavailable"
      cause: "capacity-unread"
      last?: { availableAtomic: bigint } & Observed
    }
  | { kind: "unavailable"; cause: "portal-unknown" }

export type SipaProcessingKind = SipaProcessingReason["kind"]

export interface SipaSweepBlocker {
  kind: "capacity" | "ceiling" | "operation-cap"
  observedAt: number
  zeroCapacity?: true
}

export interface SipaProcessingState {
  reason: SipaProcessingReason
  blocker?: SipaSweepBlocker
}

export function isAwaitingSweep(
  record: Pick<SipaDeposit, "phase" | "amountAtomic" | "sweepTxHash" | "inboxIndex" | "netAmount">,
): boolean {
  return (
    (record.phase === "funded" || record.phase === "broadcast" || record.phase === "sweeping") &&
    !isUnfundedSipaDeposit(record as SipaDeposit) &&
    !record.sweepTxHash &&
    !record.inboxIndex &&
    record.netAmount == null
  )
}

export function nextSipaSweepBlocker(
  previous: SipaSweepBlocker | undefined,
  reason: SipaProcessingReason,
): SipaSweepBlocker | undefined {
  switch (reason.kind) {
    case "capacity":
      return reason.requiredAtomic === undefined
        ? { kind: "capacity", observedAt: reason.observedAt, zeroCapacity: true }
        : { kind: "capacity", observedAt: reason.observedAt }
    case "ceiling":
    case "operation-cap":
      return { kind: reason.kind, observedAt: reason.observedAt }
    case "processing":
      return previous && reason.observedAt <= previous.observedAt ? previous : undefined
    case "unavailable":
      return previous?.zeroCapacity &&
        reason.cause === "amount-unknown" &&
        reason.availableAtomic > 0n &&
        reason.observedAt > previous.observedAt
        ? undefined
        : previous
    case "checking":
      return previous
  }
}

export function sipaReasonShown(
  state: SipaProcessingState | undefined,
  record: Pick<SipaDeposit, "phase" | "startTime" | "sweepTxHash" | "republishAskedAt">,
  now: number,
): state is SipaProcessingState {
  if (!state) return false
  const kind = state.reason.kind
  if (state.blocker || kind === "capacity" || kind === "ceiling" || kind === "operation-cap") {
    return true
  }
  return kind !== "unavailable" && isStuckSweep(record, now)
}

export function sipaSweepAllowed(state: SipaProcessingState | undefined): boolean {
  return !state?.blocker
}
