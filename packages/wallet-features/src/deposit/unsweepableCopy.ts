import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { DepositAmounts, SipaDeposit } from "@obsidion/front-core/headless"
import { assetFigure } from "../format"
import {
  DEPOSIT_LIMIT_BASIS,
  formatPublicLimit,
  nominalValuationNote,
} from "../limits/publicLimitWords"

type UnsweepableRecord = Pick<SipaDeposit, "messageSecret"> &
  Partial<Pick<SipaDeposit, "tokenSymbol">>

export interface UnsweepableFacts {
  amounts: Pick<DepositAmounts, "feeKnown" | "grossAtomic" | "feeAtomic" | "feeDisplay">
  nativeEth: boolean
  txAmountCap?: bigint
  asset?: { unit: string; decimals: number }
}

export function unsweepableCopy(
  record: UnsweepableRecord,
  { amounts, nativeEth, txAmountCap, asset }: UnsweepableFacts,
): string {
  const { feeKnown, grossAtomic, feeAtomic, feeDisplay } = amounts
  const symbol = asset?.unit ?? (record.tokenSymbol || WALLET_TOKEN_SYMBOL)
  const feeLabel = `${feeDisplay} ${symbol}`
  const forwarded = feeKnown ? grossAtomic - feeAtomic : grossAtomic
  const recovery = record.messageSecret
    ? "recover the money by sending it back out to an Ethereum address you control."
    : undefined
  const undiscovered =
    "Recovering the money needs details this wallet hasn't discovered yet. Check back later."
  if (nativeEth && !asset) {
    const cause =
      "This deposit address received ETH, which can't be moved into your private balance."
    return `${cause} ${recovery ? `You can ${recovery}` : undiscovered}`
  }
  if (feeKnown && grossAtomic <= feeAtomic) {
    const topUp = `Sending more to the same deposit address, so it holds more than ${feeLabel} in total, lets it move automatically.`
    const exit = recovery ? `Alternatively, you can ${recovery}` : undiscovered
    return `This deposit is at or below the network's deposit fee (${feeLabel}), so it can't be moved into your private balance. ${topUp} ${exit}`
  }
  const limit =
    asset && txAmountCap !== undefined
      ? `${assetFigure(
          txAmountCap + feeAtomic,
          asset.decimals,
          asset.unit,
        )} ${DEPOSIT_LIMIT_BASIS}.`
      : `${formatPublicLimit()} ${DEPOSIT_LIMIT_BASIS}. ${nominalValuationNote(symbol)}`
  const cause =
    txAmountCap !== undefined && forwarded > txAmountCap
      ? `This deposit is larger than the network can process in one deposit, so it can't be moved into your private balance. Waiting won't change this. Each deposit is limited to ${limit}`
      : "This deposit can't be moved into your private balance automatically. Its deposit address may already have been used once."
  const exit = recovery ? `You can ${recovery}` : undiscovered
  return `${cause} ${exit}`
}
