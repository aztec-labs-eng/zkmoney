import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"
import type { PaylinkSignupQuote } from "../../paylink/paylinkSignupQuote"
import { formatTokenAmount } from "./DepositTermsRows"

/**
 * Where a paylink-funded signup's money goes: what the user keeps, the waived tag, L1 processing
 * (sweep + portal cut + processor tip), and the prover tip for faster withdrawal proving.
 */
export function PaylinkSignupRows({
  quote,
  tokenSymbol,
  tokenDecimals,
}: {
  quote: PaylinkSignupQuote
  tokenSymbol: string
  tokenDecimals: number
}) {
  const amount = (v: bigint) => formatTokenAmount(v, tokenDecimals, tokenSymbol)
  return (
    <div className="ww-deposit-terms">
      {quote.youReceive !== undefined && (
        <ConfirmationSheetDetailRow
          label="You'll receive"
          value={<strong>{amount(quote.youReceive)}</strong>}
        />
      )}
      {quote.paylink !== undefined && (
        <ConfirmationSheetDetailRow label="Paylink" value={amount(quote.paylink)} />
      )}
      <ConfirmationSheetDetailRow
        label="Tag price"
        value={
          quote.tagWaived ? (
            <span style={{ color: "var(--accent-green)" }}>Waived</span>
          ) : (
            amount(quote.tagFee)
          )
        }
      />
      <ConfirmationSheetDetailRow label="Network fee" value={amount(quote.networkFee)} />
      <ConfirmationSheetDetailRow label="Proving fee" value={amount(quote.provingFee)} />
    </div>
  )
}
