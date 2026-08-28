import { formatUnits } from "viem"
import { formatDateLabel, formatTimeLabel } from "@obsidion/front-core"
import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"

/** Amount in the token's display units, trimmed. */
export function formatTokenAmount(amount: bigint, decimals: number, symbol: string): string {
  return `${formatUnits(amount, decimals)} ${symbol}`
}

export interface DepositTerms {
  /** `AccountRegistry.REGISTRATION_MIN`, in the fee token's base units. */
  minimum: bigint
  /** `AccountRegistry.REGISTRATION_FEE`, in the fee token's base units; owed unless `free`. */
  fee: bigint
  tokenSymbol: string
  tokenDecimals: number
  /** The campaign waived the fee (registration-fee.md Campaign: Free names). */
  free: boolean
}

/** What a deposit must cover: the floor plus the fee unless waived. */
export function depositTotal({ minimum, fee, free }: DepositTerms): bigint {
  return minimum + (free ? 0n : fee)
}

/**
 * The minimum / fee / total breakdown shared by the terms step and the deposit reveal, in the
 * design kit's detail rows; the reservation deadline sits with them when known.
 */
export function DepositTermsRows({
  deadline,
  ...terms
}: DepositTerms & {
  /** NameClaim deadline, unix seconds. */
  deadline?: number
}) {
  const { minimum, fee, tokenSymbol, tokenDecimals, free } = terms
  const amount = (v: bigint) => formatTokenAmount(v, tokenDecimals, tokenSymbol)
  const total = depositTotal(terms)
  return (
    <div className="ww-deposit-terms">
      <ConfirmationSheetDetailRow label="Minimum deposit" value={amount(minimum)} />
      <ConfirmationSheetDetailRow
        label="Registration fee"
        value={free ? <span style={{ color: "var(--accent-green)" }}>Waived</span> : amount(fee)}
      />
      {!free && fee > 0n && (
        <ConfirmationSheetDetailRow
          label="Total to send"
          value={<strong>{amount(total)}</strong>}
        />
      )}
      {deadline !== undefined && (
        <ConfirmationSheetDetailRow
          label="Reserved until"
          value={`${formatDateLabel(deadline * 1000)}, ${formatTimeLabel(deadline * 1000)}`}
        />
      )}
    </div>
  )
}
