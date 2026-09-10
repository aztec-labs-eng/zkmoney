/**
 * The running total and the primary action.
 *
 * Settlement is an exact-output swap, so what the payees receive and what leaves the wallet are two
 * different figures. Both are shown at the same weight, next to the button that commits them,
 * because approving one number and being debited another costs trust once and for good.
 */
import { formatMoney, money, percentFromBps, plural } from "./format"
import { totalsByCurrency } from "./totals"
import type { InvoiceRow, SettlementQuote } from "./types"

export type PayPanelProps = {
  selected: readonly InvoiceRow[]
  quote: SettlementQuote | null
  /** Selected first-time payees still lacking confirmation. Non-empty blocks the run. */
  blockers: readonly InvoiceRow[]
  submitting?: boolean
  onPay: () => void
}

export function PayPanel({ selected, quote, blockers, submitting, onPay }: PayPanelProps) {
  const totals = totalsByCurrency(selected)
  const totalLabel = totals.map((t) => formatMoney(t.amount, t.currency)).join(" + ")
  const blocked = blockers.length > 0
  const quoting = selected.length > 0 && !quote
  const disabled = selected.length === 0 || blocked || quoting || Boolean(submitting)

  return (
    <aside className="mx-pay" aria-label="Payment summary">
      {selected.length === 0 ? (
        <p className="mx-pay__idle">Select invoices to pay.</p>
      ) : (
        <>
          <p className="mx-pay__count">{plural(selected.length, "invoice")} selected</p>
          {quote ? <Settlement quote={quote} /> : <p className="mx-pay__quoting">Quoting…</p>}
        </>
      )}

      <button
        type="button"
        className="mx-pay__button"
        disabled={disabled}
        aria-describedby={blocked ? "mx-pay-blocked" : undefined}
        onClick={onPay}
      >
        {submitting ? "Paying…" : selected.length === 0 ? "Pay" : `Pay ${totalLabel}`}
      </button>

      {blocked ? (
        <p className="mx-pay__blocked" id="mx-pay-blocked" role="status">
          Confirm {blockers.map((row) => row.payeeName).join(", ")} first.
        </p>
      ) : null}
    </aside>
  )
}

function Settlement({ quote }: { quote: SettlementQuote }) {
  return (
    <>
      <dl className="mx-settle">
        <div className="mx-settle__row">
          <dt>Payees receive</dt>
          <dd className="mx-settle__figure">{quote.outputs.map(money).join(" + ")}</dd>
        </div>
        <div className="mx-settle__row">
          <dt>
            Debited now <span className="mx-settle__qualifier">up to</span>
          </dt>
          <dd className="mx-settle__figure">{money(quote.maxDebit)}</dd>
        </div>
        <div className="mx-settle__row mx-settle__row--minor">
          <dt>Refund, about</dt>
          <dd>{money(quote.refundEstimate)}</dd>
        </div>
      </dl>
      <p className="mx-settle__note">
        Includes a {percentFromBps(quote.bufferBps)} buffer, refunded after settlement.
      </p>
    </>
  )
}
