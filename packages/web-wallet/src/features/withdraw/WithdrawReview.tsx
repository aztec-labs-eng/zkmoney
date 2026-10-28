import type { ReactNode } from "react"
import { formatUnits, type Address } from "viem"
import { Icon } from "@obsidion/web-ds"
import { tokenAmount } from "../../ui/format"
import { MoveReview } from "../../ui/MoveReview"
import type { SwapEstimate } from "./withdrawQuote"
import { withdrawalReceiveAsset, type WithdrawalReceiveAsset } from "./withdrawAssets"
import ethIcon from "../../assets/deposit/ethereum.webp"

/** What a priced swap route pays out. */
export const estimateText = (estimate: SwapEstimate | undefined, symbol: string) =>
  estimate ? `${tokenAmount(formatUnits(estimate.amountOut, estimate.decimals))} ${symbol}` : "…"

/** The figures a withdrawal sheet confirms from. */
export function WithdrawReview({
  recipient,
  walletName,
  asset,
  send,
  gas,
  fee,
  total,
  speed,
  onNetwork,
}: {
  recipient: Address
  walletName?: string
  asset: WithdrawalReceiveAsset
  send: string
  /** The fresh flow's gas share, which lands as ETH. */
  gas?: string
  fee: string
  total: string
  /** The speed choice, where the sheet offers one. */
  speed?: ReactNode
  /** Where the sheet can switch to another chain. */
  onNetwork?: () => void
}) {
  const token = withdrawalReceiveAsset(asset)
  const ethereum = (
    <>
      <img src={ethIcon} alt="" width={16} height={16} />
      Ethereum · 1 withdrawal
    </>
  )
  return (
    <MoveReview
      to={walletName ?? <small>{recipient}</small>}
      toDetail={walletName && recipient}
      token={
        <>
          <img src={token.icon} alt="" width={16} height={16} />
          {token.symbol}
        </>
      }
      send={send}
      gas={gas}
      speed={speed}
      feeLabel="Withdrawal fee"
      fee={fee}
      totalLabel="Sending total"
      total={total}
      network={
        onNetwork ? (
          <button
            type="button"
            className="zkm-btn-reset ww-deposit__pill ww-deposit__pill--label"
            data-testid="withdraw-network"
            onClick={onNetwork}
          >
            {ethereum}
            <Icon name="chevron-down" size={16} />
          </button>
        ) : (
          ethereum
        )
      }
      note="Releasing to Ethereum can take up to 40 minutes. Once signed, the withdrawal runs in the background and the bell tracks it."
    />
  )
}
