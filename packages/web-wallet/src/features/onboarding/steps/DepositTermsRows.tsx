import { formatUnits } from "viem"
import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"

/** Amount in the token's display units, trimmed. */
export function formatTokenAmount(amount: bigint, decimals: number, symbol: string): string {
  return `${formatUnits(amount, decimals)} ${symbol}`
}

/** The fee token is a USD stable, so registration amounts read as dollars ("$15", "$9.50"). */
export function formatUsdAmount(amount: bigint, decimals: number): string {
  const value = Number(formatUnits(amount, decimals))
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: value > 0 && value < 0.01 ? 6 : 2,
  })}`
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
  const amount = (v: bigint) => formatUsdAmount(v, tokenDecimals)
  const total = depositTotal(terms)
  return (
    <div className="ww-deposit-terms">
      <ConfirmationSheetDetailRow label="Total to send" value={<strong>{amount(total)}</strong>} />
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
