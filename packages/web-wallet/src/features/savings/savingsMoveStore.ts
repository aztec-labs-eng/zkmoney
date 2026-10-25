import { SavingsMoveStorage } from "@obsidion/front-core"
import type { Address, Hex } from "viem"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

let store: SavingsMoveStorage | undefined

/** The moves this browser made, one store per page load. */
export function getSavingsMoveStore(): SavingsMoveStorage {
  return (store ??= new SavingsMoveStorage(webStorage))
}

/** Marks recovered each old version's move whose deposit a refund to `to` in `txHash` returned. */
export async function noteRefundedSavingsMoves(
  leafIndexes: readonly string[],
  to: Address,
  txHash: Hex,
) {
  if (!leafIndexes.length) return
  const moves = getSavingsMoveStore()
  await moves.load()
  for (const move of moves.list()) {
    if (
      move.retired &&
      !move.recovered &&
      move.deposit &&
      leafIndexes.includes(move.deposit.inboxIndex)
    )
      await moves.put({ ...move, recovered: { to, txHashes: [txHash] } })
  }
}
