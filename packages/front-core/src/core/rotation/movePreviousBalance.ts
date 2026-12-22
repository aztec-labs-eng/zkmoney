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
import type { TxOutcome } from "./backupRotationFlow"
import { planMove, unreadDeposits } from "./planMove"
import { isDust } from "./previousAccount"

export interface PreviousMoveDeps {
  saved: Pick<SavedPreviousAccount, "move" | "saveMove" | "clearMove">
  operations: Pick<Operations, "view">
  address: string
  destination: string
  shape(): Promise<SpendShape>
  cap: bigint
  dust: bigint
  send(
    amount: bigint,
    operationId: string,
    onTxHash: TxHashCallback,
    signal: AbortSignal,
  ): Promise<void>
  settled(txHash: string, expiresAtMs: number, signal: AbortSignal): Promise<TxOutcome | undefined>
  destinationOk(): Promise<boolean>
  now(): number
}

export type PreviousMoveResult =
  | { kind: "done" }
  | { kind: "refused"; reason: "spend" | "destination"; amount: bigint }
  | { kind: "stopped" }

const DONE: PreviousMoveResult = { kind: "done" }
const STOPPED: PreviousMoveResult = { kind: "stopped" }

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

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
    if (saved) throw err
    if (isSpendEnvelopeRefusal(err)) return { kind: "refused", reason: "spend", amount }
    if (signal.aborted) return STOPPED
    throw err
  }
  if (!saved) throw new WalletError("invariant", "previous account move: the send saved no hash")
  return undefined
}
