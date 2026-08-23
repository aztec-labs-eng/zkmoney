import { formatUnits } from "viem"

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

/** The minimum / fee / total breakdown shared by the terms step and the deposit reveal. */
export function DepositTermsRows(terms: DepositTerms) {
  const { minimum, fee, tokenSymbol, tokenDecimals, free } = terms
  const amount = (v: bigint) => formatTokenAmount(v, tokenDecimals, tokenSymbol)
  const total = depositTotal(terms)
  return (
    <div className="ww-deposit-panel__rows">
      <div className="ww-deposit-panel__row">
        <span>Minimum deposit</span>
        <span className="ww-deposit-panel__row-value">{amount(minimum)}</span>
      </div>
      <div className="ww-deposit-panel__row">
        <span>Registration fee</span>
        <span
          className="ww-deposit-panel__row-value"
          style={free ? { color: "var(--accent-green)" } : undefined}
        >
          {free ? "Waived" : amount(fee)}
        </span>
      </div>
      {!free && fee > 0n && (
        <div className="ww-deposit-panel__row ww-deposit-panel__row--total">
          <span>Total to send</span>
          <span className="ww-deposit-panel__row-value">{amount(total)}</span>
        </div>
      )}
    </div>
  )
}
