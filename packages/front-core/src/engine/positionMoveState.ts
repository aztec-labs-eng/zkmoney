/**
 * Where a position move stands, from its record and what the wallet last read on L1. A move that
 * waits on an L1 condition is delayed or needs recovery, never failed.
 */
import type { Address } from "viem"
import type { WithdrawalRecord } from "../core/services/bridge/types"
import type { SavingsMove } from "../oxide/savingsMoves"

/** The relayer operations a move's burn broadcasts. */
export type PositionMoveOperation = "release" | "escrowRun"

/**
 * What a delayed move waits on. `illiquidVault`: the vault cannot redeem the shares until its
 * markets have liquidity. `vaultFull`: the vault takes no more deposits. `wrapperPaused`: the
 * position token's wrapper reverts share transfers. `relayerDropped`: no known condition, and the
 * relayer dropped the operation after its max pending age.
 */
export type PositionMoveDelay = "illiquidVault" | "vaultFull" | "wrapperPaused" | "relayerDropped"

export type PositionMoveState =
  | { kind: "pending" }
  | {
      kind: "delayed"
      reason: PositionMoveDelay
      /** The relayer dropped this operation; it runs only when broadcast again. */
      rebroadcast?: PositionMoveOperation
    }
  /** The escrow's run reverts, so `recoverERC20` is the only exit for what it holds. */
  | { kind: "needsRecovery"; reason: "escrowReverts"; fundsAt: Address }
  | { kind: "done" }
  | { kind: "recovered"; to: Address }
  /** The burn never landed: nothing left the source. */
  | { kind: "failed" }

export type PositionMove = Pick<SavingsMove, "direction" | "escrow" | "deposit" | "recovered">

export interface PositionMoveObservations {
  /** Wall time, ms: the relayer ages an operation on its own clock. */
  now: number
  /** The burn's withdrawal record. `done` means the release ran. */
  burn: Pick<WithdrawalRecord, "phase" | "startTime" | "minedAt">
  /** The relayer's max pending age, ms. */
  maxPendingAgeMs: number
  /**
   * The escrow, read once the release ran: what it holds in the vault's units (shares moving out,
   * assets moving in), and whether its run simulates.
   */
  escrow?: { balance: bigint; runSimulates: boolean }
  /** The position's ERC-4626 vault, read for the escrow. */
  vault?: { maxRedeem: bigint; maxDeposit: bigint }
  /** The position token's wrapper is paused. */
  wrapperPaused?: boolean
}

const PENDING: PositionMoveState = { kind: "pending" }

export function selectPositionMoveState(
  move: PositionMove,
  seen: PositionMoveObservations,
): PositionMoveState {
  if (move.recovered) return { kind: "recovered", to: move.recovered.to }
  if (move.deposit?.claimed) return { kind: "done" }
  const { burn, escrow, vault } = seen
  if (burn.phase === "failed") return { kind: "failed" }
  // The relayer records both operations when it sees the burn, moments after `minedAt`.
  const dropped = seen.now - (burn.minedAt ?? burn.startTime) >= seen.maxPendingAgeMs
  const delayed = (reason: PositionMoveDelay, operation: PositionMoveOperation) => ({
    kind: "delayed" as const,
    reason,
    ...(dropped ? { rebroadcast: operation } : {}),
  })
  if (burn.phase === "finalizing_l1") {
    // Moving out, the release transfers the position's shares out of the portal.
    if (move.direction === "out" && seen.wrapperPaused) return delayed("wrapperPaused", "release")
    return dropped ? delayed("relayerDropped", "release") : PENDING
  }
  // Not released yet, or the escrow already ran and the claim follows.
  if (burn.phase !== "done" || !escrow || escrow.balance === 0n) return PENDING
  if (seen.wrapperPaused) return delayed("wrapperPaused", "escrowRun")
  if (vault && move.direction === "out" && vault.maxRedeem < escrow.balance)
    return delayed("illiquidVault", "escrowRun")
  if (vault && move.direction === "in" && vault.maxDeposit < escrow.balance)
    return delayed("vaultFull", "escrowRun")
  if (!escrow.runSimulates)
    return { kind: "needsRecovery", reason: "escrowReverts", fundsAt: move.escrow }
  return dropped ? delayed("relayerDropped", "escrowRun") : PENDING
}
