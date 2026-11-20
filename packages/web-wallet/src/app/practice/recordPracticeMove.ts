import { WalletError } from "@obsidion/core/errors"
import { zeroAddress, zeroHash } from "viem"
import { practiceRecordId } from "./practiceRecordId"
import { adjustPracticeBalance } from "./adjustPracticeBalance"
import type { Session } from "../../session/session"
import type { SavingsLineFigures } from "../../features/savings/savingsLine"

export function practiceMoveShares(
  assets: bigint,
  price: NonNullable<SavingsLineFigures["price"]>,
  direction: "in" | "out",
) {
  const scaled = assets * 10n ** BigInt(price.shareDecimals)
  return (scaled + (direction === "in" ? 0n : price.sharePrice - 1n)) / price.sharePrice
}

export async function recordPracticeMove(
  session: Session,
  holding: SavingsLineFigures,
  direction: "in" | "out",
  assets: bigint,
) {
  const store = session.balanceStore
  const price = holding.price
  if (
    session.namespace.id !== "practice" ||
    !store ||
    !price ||
    assets <= 0n ||
    price.sharePrice <= 0n
  )
    throw new WalletError("wallet.notReady", "Practice balance unavailable")
  const into = direction === "in"
  const shares = practiceMoveShares(assets, price, direction)
  const main = session.balances.view.get().token
  if (!main || shares <= 0n || main === holding.line.l2Token)
    throw new WalletError("wallet.notReady", "Practice balance unavailable")
  const at = session.page.now()
  const id = practiceRecordId()
  await Promise.all([store.ready, session.moves.ready])
  await session.db.write(async (w) => {
    await adjustPracticeBalance(session, main, into ? -assets : assets, at, w)
    await adjustPracticeBalance(session, holding.line.l2Token, into ? shares : -shares, at, w)
    const saved = await session.moves.apply(
      id,
      {
        type: "migrated",
        at,
        record: {
          id,
          replayedFrom: id,
          direction,
          amount: into ? assets : shares,
          assets,
          holdingId: holding.line.id,
          phase: "claimed",
          startTime: at,
          endTime: at,
          rail: "skyEscrow",
          escrow: { address: zeroAddress, factory: zeroAddress, tip: 0n },
          recipientCommitment: zeroHash,
          nonce: zeroHash,
          scanFrom: 0n,
          deposit: { inboxIndex: 0n, amount: into ? shares : assets, at },
        },
      },
      w,
    )
    if (!saved) throw new WalletError("invariant", "Practice move already recorded")
  })
}
