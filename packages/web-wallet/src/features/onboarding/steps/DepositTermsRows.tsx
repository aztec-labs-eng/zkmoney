import { formatUnits } from "viem"
import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"
import type { Network } from "@obsidion/core/types"
import { depositTokensFor } from "../../deposit/loadDepositFacts"
import { usdBalance } from "../../../ui/format"

/** Amount in the token's display units, trimmed. */
export function formatTokenAmount(amount: bigint, decimals: number, symbol: string): string {
  return `${formatUnits(amount, decimals)} ${symbol}`
}

/**
 * What a registration costs, as money. The rail's token is a dollar stablecoin, so a price is a
 * price — naming the token where an amount belongs asks the reader to convert, and says nothing
 * about what they may fund with. The asset appears once, beside the address, as what to send.
 */
export function formatDepositAmount(amount: bigint, decimals: number): string {
  return usdBalance(formatUnits(amount, decimals))
}

/** Whole cents, rounded up or down in the token's integer arithmetic. */
function cents(amount: bigint, decimals: number, up: boolean): bigint {
  if (decimals <= 2) return amount * 10n ** BigInt(2 - decimals)
  const step = 10n ** BigInt(decimals - 2)
  const whole = amount / step
  return up && amount % step !== 0n ? whole + 1n : whole
}

/** A required amount, as money: rounded up to the cent, so sending what it says always covers it. */
export function formatDepositDue(amount: bigint, decimals: number): string {
  return usdBalance(formatUnits(cents(amount, decimals, true), 2))
}

/** An amount already at the address: rounded down to the cent, never more than is there. */
export function formatDepositSeen(amount: bigint, decimals: number): string {
  return usdBalance(formatUnits(cents(amount, decimals, false), 2))
}

/**
 * What a registration may be funded with, from the same picker the deposit screen offers: the
 * token the pool settles in, plus the stablecoins it swaps into that token. Network-dependent —
 * only mainnet's pool has the swap — and a safety line rather than a price, since anything else
 * sent to the address strands there.
 */
export function fundingAssetsLabel(network: Network): string {
  const assets = depositTokensFor(network).map((token) => token.symbol)
  if (assets.length < 2) return assets[0] ?? ""
  return `${assets.slice(0, -1).join(", ")} or ${assets[assets.length - 1]}`
}

export interface DepositTerms {
  /** Signed minimum after the registration fee, before the portal funding deduction. */
  minimum: bigint
  /** Portal funding deduction, unknown until the deployed contract is read. */
  fpcCut?: bigint
  /** Owed above the minimum, in the fee token's base units: the tag price, or for a free tag the
   *  relayer's sweep fee, which no signed fee can dip below. */
  fee: bigint
  tokenSymbol: string
  tokenDecimals: number
  /** The campaign waived the tag price; `fee` is then the relayer's cut. */
  free: boolean
}

/** What a deposit must cover: the floor plus the fee. */
export function depositTotal({ minimum, fee }: DepositTerms): bigint {
  return minimum + fee
}

/**
 * What the deposit buys: the total, ruled off from the split it covers.
 */
export function DepositTermsRows({
  networkLabel,
  ...terms
}: DepositTerms & {
  /** The chain the deposit is sent on, e.g. "Ethereum (ERC20)". */
  networkLabel?: string
}) {
  const { minimum, fee, tokenDecimals, free, fpcCut } = terms
  const amount = (v: bigint) => formatDepositAmount(v, tokenDecimals)
  const total = depositTotal(terms)
  return (
    <div className="ww-deposit-terms">
      <ConfirmationSheetDetailRow
        label="Total to send"
        value={<strong>{formatDepositDue(total, tokenDecimals)}</strong>}
      />
      <ConfirmationSheetDetailRow
        label="Tag price"
        value={free ? <span style={{ color: "var(--accent-green)" }}>Waived</span> : amount(fee)}
      />
      {free && fee > 0n && <ConfirmationSheetDetailRow label="Network fee" value={amount(fee)} />}
      <ConfirmationSheetDetailRow
        label="Network funding"
        value={fpcCut === undefined ? "Checking…" : amount(fpcCut)}
      />
      <ConfirmationSheetDetailRow
        label="Opening balance"
        value={
          fpcCut === undefined ? "Checking…" : amount(minimum > fpcCut ? minimum - fpcCut : 0n)
        }
      />
      {networkLabel && <ConfirmationSheetDetailRow label="Network" value={networkLabel} />}
    </div>
  )
}
