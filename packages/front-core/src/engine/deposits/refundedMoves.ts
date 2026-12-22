import { bestEffort } from "@obsidion/core/errors"
import type { Address, Hash } from "viem"
import { noteRefundedMoves, type MoveStore } from "../moves/moves"

export interface RefundedMoves {
  note(
    deposits: readonly { leafIndex: string; amount: string }[],
    to: Address,
    txHash: Hash,
  ): Promise<void>
}

export const refundedMoves = (session: {
  moves: Pick<MoveStore, "view" | "apply">
  page: { now: () => number }
}): RefundedMoves => ({
  note: async (deposits, to, txHash) =>
    void (await bestEffort(
      "unknown",
      noteRefundedMoves(session.moves, deposits, { to, txHash, at: session.page.now() }),
    )),
})
