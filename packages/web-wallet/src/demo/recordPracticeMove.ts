import { WalletError } from "@obsidion/core/errors"
import { zeroAddress, zeroHash } from "viem"
import { practiceRecordId } from "./practiceRecordId"
import type { Session } from "../session/session"
import type { SavingsLineFigures } from "../features/savings/savingsLine"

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
  const balances = store.view.get().records
  const main = balances.find((b) => b.token === session.balances.view.get().token)
  const vault = balances.find((b) => b.token === holding.line.l2Token && b.scope === main?.scope)
  const shares = (assets * 10n ** BigInt(price.shareDecimals)) / price.sharePrice
  const into = direction === "in"
  if (!main || !vault || shares <= 0n || (into ? main.atomic < assets : vault.atomic < shares))
    throw new WalletError("wallet.notReady", "Practice balance unavailable")
  const at = session.page.now()
  const id = practiceRecordId()
  await session.moves.apply(id, {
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
  })
  await store.write(
    main.scope,
    main.token,
    main.atomic + (into ? -assets : assets),
    main.anchor,
    at,
    main.symbol,
  )
  await store.write(
    vault.scope,
    vault.token,
    vault.atomic + (into ? shares : -shares),
    vault.anchor,
    at,
    vault.symbol,
  )
}
