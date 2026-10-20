import { money } from "@obsidion/front-core"
import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"
import type { PaylinkSignupQuote } from "../../paylink/paylinkSignupQuote"
import { DEPOSIT_TERMS_PENDING } from "./DepositTermsRows"

const centsAmount = (amount: bigint, decimals: number, symbol: string) =>
  money(amount, decimals, { unit: symbol, cents: true })

/**
 * Where a paylink-funded signup's funds go: the tag price (free when the signed fee is the sweep
 * fee), one network fee (sweep fee, both portal cuts, the relayer tip, the committed prover tip,
 * the dust the sweep returns), and what the user keeps, counting a signed minimum's excess the
 * sweep returns after registration, so the rows sum to the payment. Every figure waits for its own
 * read rather than showing one that would move once a cut or the sweep fee lands.
 */
export function PaylinkSignupRows({
  quote,
  tokenSymbol,
  tokenDecimals,
  speed,
}: {
  quote?: PaylinkSignupQuote
  tokenSymbol: string
  tokenDecimals: number
  /** The speed choice, on a surface that offers one. */
  speed?: React.ReactNode
}) {
  const amount = (v: bigint | undefined) =>
    v === undefined ? DEPOSIT_TERMS_PENDING : centsAmount(v, tokenDecimals, tokenSymbol)
  const row = (id: string, label: string, value: React.ReactNode) => (
    <ConfirmationSheetDetailRow
      label={label}
      value={<span data-testid={`paylink-signup-${id}`}>{value}</span>}
    />
  )
  return (
    <div className="ww-deposit-terms">
      {row(
        "tag-price",
        "Name price",
        quote?.tagWaived === undefined ? (
          DEPOSIT_TERMS_PENDING
        ) : quote.tagWaived ? (
          <span style={{ color: "var(--accent-green)" }}>Free with ticket</span>
        ) : (
          amount(quote.tagFee)
        ),
      )}
      {speed}
      {row(
        "network-fee",
        "Network fee",
        amount(quote === undefined ? undefined : quote.networkFee + quote.provingFee),
      )}
      {(quote === undefined || quote.youReceive !== undefined) &&
        row(
          "balance-after",
          "Your balance after",
          <strong>
            {amount(
              quote?.youReceive === undefined ? undefined : quote.youReceive + quote.returned,
            )}
          </strong>,
        )}
    </div>
  )
}
