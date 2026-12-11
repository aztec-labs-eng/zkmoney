/**
 * Forwards what reached the previous account to the session's account, one chunk in flight at a
 * time. The chunk is saved before its transfer leaves and is resolved by its Operation's hash before
 * anything else, so a reload or a second run never sends twice for one chunk.
 */
import { MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import {
  isSpendEnvelopeRefusal,
  nextOperationId,
  type SpendShape,
  type TxHashCallback,
} from "@obsidion/sdk"
import { WalletError } from "../../engine/errors"
import type { SavedPreviousAccount } from "../../engine/account/savedPreviousAccount"
import { operationIndex, withOperation, type Operations } from "../../engine/operations/operations"
import { loadRecords } from "../../engine/store/persistentStore"
import {
  isPaylinkAlreadySpentRevert,
  isPaylinkWindowRevert,
} from "../services/paylink/refundRevert"
import type { TxOutcome } from "./backupRotationFlow"
import { planMove, unreadDeposits } from "./planMove"
import { isDust } from "./previousAccount"

export interface PreviousMoveDeps {
  saved: Pick<SavedPreviousAccount, "move" | "saveMove" | "clearMove">
  /** The session's Operations, which hold each chunk's hash. */
  operations: Pick<Operations, "view">
  /** The previous account, which the move sends from. */
  address: string
  /** The session's account. */
  destination: string
  /** The source's shape on the moved token, read while no chunk is in flight. */
  shape(): Promise<SpendShape>
  cap: bigint
  /** The smallest balance worth a transfer. */
  dust: bigint
  /**
   * One sponsored transfer of `amount` to the destination, as Operation `operationId`, which holds
   * its hash before `onTxHash` runs. `onTxHash` is awaited before it leaves; an abort seen before
   * the signing call throws with nothing sent.
   */
  send(
    amount: bigint,
    operationId: string,
    onTxHash: TxHashCallback,
    signal: AbortSignal,
  ): Promise<void>
  /** The chunk's outcome once {@link chunkSettled} accepts it; undefined once `signal` aborts first. */
  settled(txHash: string, expiresAtMs: number, signal: AbortSignal): Promise<TxOutcome | undefined>
  /** Whether the destination is still the session's verified account. */
  destinationOk(): Promise<boolean>
  now(): number
}

/**
 * How a run ends. A `spend` refusal names the chunk the transfer's envelope refused; a
 * `destination` one is a failed destination check, with no new chunk sent.
 */
export type PreviousMoveResult =
  | { kind: "done" }
  | { kind: "refused"; reason: "spend" | "destination"; amount: bigint }
  | { kind: "stopped" }

const DONE: PreviousMoveResult = { kind: "done" }
const STOPPED: PreviousMoveResult = { kind: "stopped" }

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * Checkpointed or final, whether the transfer took effect or not: either way the next chunk is cut
 * from the live shape.
 */
export function chunkSettled(outcome: TxOutcome): boolean {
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

/**
 * Moves the previous account's balance to the destination: the saved chunk first, by its
 * Operation's hash, then one chunk at a time cut from the live shape. A saved chunk whose Operation
 * is gone counts as settled: the sweep takes a sent Operation only 30 days after the chain settled
 * it, and keeps one that failed with its hash.
 */
export async function movePreviousBalance(
  deps: PreviousMoveDeps,
  signal: AbortSignal,
): Promise<PreviousMoveResult> {
  for (;;) {
    const move = await deps.saved.move(deps.address)
    if (move) {
      const { op } = withOperation(move, operationIndex(await loadRecords(deps.operations.view)))
      if (op?.txHash && !(await deps.settled(op.txHash, move.expiresAtMs, signal))) return STOPPED
      await deps.saved.clearMove(deps.address, move.operationId)
      // An earlier session's chunk: this session's account was never checked as its destination.
      if (!sameAddress(move.destination, deps.destination))
        return { kind: "refused", reason: "destination", amount: move.amount }
      continue
    }
    if (signal.aborted) return STOPPED
    const shape = await deps.shape()
    if (isDust(shape.balance, deps.dust)) return DONE
    const chunk = planMove(shape, deps.cap, unreadDeposits(shape)).chunks[0]
    if (!chunk) return DONE
    if (!(await deps.destinationOk()))
      return { kind: "refused", reason: "destination", amount: chunk.amount }
    if (signal.aborted) return STOPPED
    const ended = await sendChunk(deps, chunk.amount, signal)
    if (ended) return ended
  }
}

/** What taking back the previous account's open paylinks reads and sends. */
export interface PreviousLinksDeps {
  /** The open links the account made, by fragment, none with a refund out. */
  links(): Promise<string[]>
  /** Whether the chain lets the link be taken back now; any other answer leaves it alone. */
  refundable(link: string): Promise<"now" | "later" | "spending" | "spent">
  /**
   * One sponsored refund of the link to the account, as Operation `operationId`, which holds its
   * hash before `onTxHash` runs.
   */
  refund(link: string, operationId: string, onTxHash: TxHashCallback): Promise<void>
  /** The refund's outcome once {@link chunkSettled} accepts it; undefined once `signal` aborts first. */
  settled(txHash: string, expiresAtMs: number, signal: AbortSignal): Promise<TxOutcome | undefined>
  now(): number
}

/**
 * Takes back the open paylinks the previous account made, one refund at a time, each waited on
 * until it settles, so the balance move after it carries their funds. A link the chain or the
 * escrow refuses to refund now is left alone. A refund out is never sent again: its link no longer
 * reads as open.
 */
export async function takeBackPreviousLinks(
  deps: PreviousLinksDeps,
  signal: AbortSignal,
): Promise<PreviousMoveResult> {
  for (const link of await deps.links()) {
    if (signal.aborted) return STOPPED
    if ((await deps.refundable(link)) !== "now") continue
    if (signal.aborted) return STOPPED
    let out: { txHash: string; expiresAtMs: number } | undefined
    try {
      await deps.refund(link, nextOperationId("paylink-refund"), async (txHash, meta) => {
        out = { txHash, expiresAtMs: Math.min(meta.expiresAtMs, deps.now() + MAX_TX_LIFETIME_MS) }
      })
    } catch (err) {
      // A refund out may still land, and its link no longer reads as open.
      if (out) throw err
      // Spent or out of its window since the read: nothing left, and nothing sent.
      if (isPaylinkAlreadySpentRevert(err) || isPaylinkWindowRevert(err)) continue
      throw err
    }
    if (!out) throw new WalletError("invariant", "previous account links: the refund saved no hash")
    if (!(await deps.settled(out.txHash, out.expiresAtMs, signal))) return STOPPED
  }
  return DONE
}

/** One chunk out, saved first; answers how the run ends when the send fails before that. */
async function sendChunk(
  deps: PreviousMoveDeps,
  amount: bigint,
  signal: AbortSignal,
): Promise<PreviousMoveResult | undefined> {
  let saved = false
  const operationId = nextOperationId("send")
  const onTxHash: TxHashCallback = async (_txHash, { expiresAtMs }) => {
    await deps.saved.saveMove(deps.address, {
      destination: deps.destination,
      operationId,
      expiresAtMs: Math.min(expiresAtMs, deps.now() + MAX_TX_LIFETIME_MS),
      amount,
    })
    saved = true
  }
  try {
    await deps.send(amount, operationId, onTxHash, signal)
  } catch (err) {
    // A saved chunk may have left; it is resolved by its Operation's hash, never sent again.
    if (saved) throw err
    if (isSpendEnvelopeRefusal(err)) return { kind: "refused", reason: "spend", amount }
    if (signal.aborted) return STOPPED
    throw err
  }
  if (!saved) throw new WalletError("invariant", "previous account move: the send saved no hash")
  return undefined
}
