import { SavingsMoveStorage } from "@obsidion/front-core"
import type { SavingsMoveRecord } from "@obsidion/front-core"
import type { Address, Hex } from "viem"
import { webStorage } from "../../../platform/storage/WebStorageAdapter"

let store: SavingsMoveStorage | undefined

/** The Sky escrow moves this browser made or adopted, one store per page load. */
export function getEscrowMoveStore(): SavingsMoveStorage {
  return (store ??= new SavingsMoveStorage(webStorage))
}

/** Marks `move` recovered: its escrow's DAI went to `to` in `txHash`. */
export async function markEscrowRecovered(
  move: SavingsMoveRecord,
  to: Address,
  txHash: Hex,
): Promise<void> {
  const moves = getEscrowMoveStore()
  await moves.load()
  await moves.put({
    ...(moves.get(move.withdrawalLocalId) ?? move),
    recovered: { to, txHashes: [txHash] },
  })
}
