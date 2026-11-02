/**
 * Forwards what reached the previous account to the session's account, one chunk in flight at a
 * time. A run stopped with a chunk in flight leaves it: a later run cuts from the live shape, so it
 * may send what that chunk still moves, which fails on spent notes or moves more to the same account.
 */
import { MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import { isSpendEnvelopeRefusal, type SpendShape, type TxHashCallback } from "@obsidion/sdk"
import { WalletError } from "../../engine/errors"
import type { TxOutcome } from "./backupRotationFlow"
import { planMove, unreadDeposits } from "./planMove"
import { isDust } from "./previousAccount"

/** How long a run waits before reading the chunk in flight again. */
export const PREVIOUS_MOVE_POLL_MS = 15_000

export interface PreviousMoveDeps {
  /** The source's shape on the moved token, read while no chunk is in flight. */
  shape(): Promise<SpendShape>
  cap: bigint
  /** The smallest balance worth a transfer. */
  dust: bigint
  /**
   * One sponsored transfer of `amount` to the destination. An abort seen before the signing call
   * throws with nothing sent.
   */
  send(amount: bigint, onTxHash: TxHashCallback, signal: AbortSignal): Promise<void>
  /** `txOutcome` over the node and the wallet's clock. */
  outcome(txHash: string, expiresAtMs: number): Promise<TxOutcome>
  /** Whether the destination is still the session's verified account. */
  destinationOk(): Promise<boolean>
  sleep(ms: number): Promise<void>
  now(): number
}

/**
 * How a run ends. A `spend` refusal names the chunk the transfer's envelope refused; a
 * `destination` one is a failed destination check, with no chunk sent.
 */
export type PreviousMoveResult =
  | { kind: "done" }
  | { kind: "refused"; reason: "spend" | "destination"; amount: bigint }
  | { kind: "stopped" }

const DONE: PreviousMoveResult = { kind: "done" }
const STOPPED: PreviousMoveResult = { kind: "stopped" }

type Sent = { txHash: string; expiresAtMs: number }

/**
 * Checkpointed or final, whether the transfer took effect or not: either way the next chunk is cut
 * from the live shape.
 */
function settled(outcome: TxOutcome): boolean {
  switch (outcome.kind) {
    case "included":
      return outcome.checkpointed
    case "mined":
    case "reverted":
    case "dead":
      return true
    default:
      return false
  }
}

/** Moves the previous account's balance to the destination, one chunk at a time. */
export async function movePreviousBalance(
  deps: PreviousMoveDeps,
  signal: AbortSignal,
): Promise<PreviousMoveResult> {
  for (;;) {
    if (signal.aborted) return STOPPED
    const shape = await deps.shape()
    if (isDust(shape.balance, deps.dust)) return DONE
    const chunk = planMove(shape, deps.cap, unreadDeposits(shape)).chunks[0]
    if (!chunk) return DONE
    if (!(await deps.destinationOk()))
      return { kind: "refused", reason: "destination", amount: chunk.amount }
    if (signal.aborted) return STOPPED
    const sent = await sendChunk(deps, chunk.amount, signal)
    if ("kind" in sent) return sent
    while (!settled(await deps.outcome(sent.txHash, sent.expiresAtMs))) {
      if (signal.aborted) return STOPPED
      await deps.sleep(PREVIOUS_MOVE_POLL_MS)
    }
  }
}

/** One chunk out; answers its hash, or how the run ends when the send fails before it has one. */
async function sendChunk(
  deps: PreviousMoveDeps,
  amount: bigint,
  signal: AbortSignal,
): Promise<PreviousMoveResult | Sent> {
  let sent: Sent | undefined
  const onTxHash: TxHashCallback = async (txHash, { expiresAtMs }) => {
    sent = { txHash, expiresAtMs: Math.min(expiresAtMs, deps.now() + MAX_TX_LIFETIME_MS) }
  }
  try {
    await deps.send(amount, onTxHash, signal)
  } catch (err) {
    // A chunk with a hash may have left, so its failure is the run's.
    if (sent) throw err
    if (isSpendEnvelopeRefusal(err)) return { kind: "refused", reason: "spend", amount }
    if (signal.aborted) return STOPPED
    throw err
  }
  if (!sent) throw new WalletError("invariant", "previous account move: the send gave no hash")
  return sent
}
