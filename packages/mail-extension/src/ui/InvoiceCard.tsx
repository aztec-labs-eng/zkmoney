/** One invoice in the digest: what would be paid, to whom, and how much of that is provable. */
import { cx, formatMoney, formatMonth, plural } from "./format"
import { VerificationBadge, VerificationNote } from "./VerificationBadge"
import type { InvoiceRow } from "./types"

export type InvoiceCardProps = {
  row: InvoiceRow
  selected: boolean
  /** Only meaningful for a first-time payee. */
  confirmed: boolean
  onToggleSelect: (id: string, selected: boolean) => void
  onToggleConfirm: (id: string, confirmed: boolean) => void
  disabled?: boolean
}

export function InvoiceCard({
  row,
  selected,
  confirmed,
  onToggleSelect,
  onToggleConfirm,
  disabled,
}: InvoiceCardProps) {
  const firstTime = row.history.kind === "first-time"
  const tampered = row.verification.status === "tampered"
  const cautioned = !tampered && row.verification.status !== "aligned"
  const guessed = row.extraction?.method === "heuristic"
  const className = cx(
    "mx-card",
    selected && "mx-card--selected",
    firstTime && "mx-card--new",
    cautioned && "mx-card--caution",
    tampered && "mx-card--danger",
  )

  return (
    <li className={className}>
      <input
        id={`pick-${row.id}`}
        className="mx-card__pick"
        type="checkbox"
        checked={selected}
        disabled={disabled}
        onChange={(e) => onToggleSelect(row.id, e.currentTarget.checked)}
      />
      <div className="mx-card__body">
        <div className="mx-card__head">
          <label className="mx-card__payee" htmlFor={`pick-${row.id}`}>
            {row.payeeName}
          </label>
          <span className="mx-card__amount">{formatMoney(row.amount, row.currency)}</span>
        </div>

        <p className="mx-card__meta">
          <span className="mx-card__ref">{row.reference}</span>
          <Dot />
          <span>{row.payeeDomain}</span>
          {row.history.kind === "known" ? (
            <>
              <Dot />
              <span>
                Paid {plural(row.history.paidCount, "time")}, last{" "}
                {formatMonth(row.history.lastPaidAt)}
              </span>
            </>
          ) : null}
        </p>

        <div className="mx-card__badges">
          <VerificationBadge result={row.verification} />
          {guessed ? (
            <span className="mx-badge mx-badge--unknown">Read from the email text</span>
          ) : null}
        </div>
        <VerificationNote result={row.verification} />

        {firstTime ? (
          <FirstTimeConfirm
            row={row}
            selected={selected}
            confirmed={confirmed}
            disabled={disabled}
            onToggleConfirm={onToggleConfirm}
          />
        ) : null}

        {row.sourceSubject ? <p className="mx-card__subject">{row.sourceSubject}</p> : null}
      </div>
    </li>
  )
}

const Dot = () => (
  <span className="mx-card__sep" aria-hidden="true">
    ·
  </span>
)

/**
 * The per-item gate on a first-time payee.
 *
 * It stays disabled until the row is selected, which is the point: a new payee costs two deliberate
 * clicks and cannot be swept up by a batch action.
 */
function FirstTimeConfirm({
  row,
  selected,
  confirmed,
  disabled,
  onToggleConfirm,
}: {
  row: InvoiceRow
  selected: boolean
  confirmed: boolean
  disabled?: boolean
  onToggleConfirm: (id: string, confirmed: boolean) => void
}) {
  return (
    <div className={cx("mx-confirm", confirmed && "mx-confirm--done")}>
      <p className="mx-confirm__title">You have not paid this payee before</p>
      <label className="mx-confirm__check">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={disabled || !selected}
          onChange={(e) => onToggleConfirm(row.id, e.currentTarget.checked)}
        />
        <span>
          I checked {row.reference} and the bank details against {row.payeeDomain}
        </span>
      </label>
      {!selected ? <p className="mx-confirm__hint">Select this invoice to confirm it.</p> : null}
    </div>
  )
}
