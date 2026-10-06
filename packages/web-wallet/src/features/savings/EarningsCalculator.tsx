import { useState } from "react"
import { projectSavings } from "@obsidion/front-core"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"

export const CALCULATOR_HORIZONS = [1, 5, 10, 20] as const
export type CalculatorHorizon = (typeof CALCULATOR_HORIZONS)[number]

/** `5.5%` from a yearly fraction. */
export const apyPercent = (apy: number) => `${(apy * 100).toFixed(1)}%`

const whole = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`
const years = (n: number) => `${n} ${n === 1 ? "year" : "years"}`

function AmountField({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (n: number) => void
}) {
  return (
    <label className="ww-calc__field">
      <span>{label}</span>
      <span className="ww-calc__box">
        <input
          inputMode="numeric"
          aria-label={label}
          value={`$${value}`}
          onChange={(e) =>
            onChange(Math.min(1_000_000_000, Number(e.target.value.replace(/[^\d]/g, "")) || 0))
          }
        />
        <small>USD</small>
      </span>
    </label>
  )
}

/**
 * What a start amount and a monthly top-up grow to at today's rate. The page card keeps the
 * headline and a split bar; the sheet adds the rate, a 20-year horizon, the yearly bars and table.
 */
export function EarningsCalculator({
  apy,
  detailed = false,
  initialStart = 500,
  onMove,
}: {
  apy: number | undefined
  detailed?: boolean
  initialStart?: number
  onMove: (amount: number) => void
}) {
  const [start, setStart] = useState(initialStart)
  const [monthly, setMonthly] = useState(50)
  const [horizon, setHorizon] = useState<CalculatorHorizon>(5)
  const rows = projectSavings(start, monthly, horizon, apy ?? 0)
  const last = rows[rows.length - 1]
  const peak = Math.max(last.balance, 1)
  const rateLabel = apy === undefined ? "the current rate" : `${apyPercent(apy)} APY`
  return (
    <div className="ww-calc" data-detailed={detailed || undefined}>
      <div className="ww-calc__fields">
        <AmountField label="Starting amount" value={start} onChange={setStart} />
        <AmountField label="Monthly top-up" value={monthly} onChange={setMonthly} />
        {detailed && (
          <label className="ww-calc__field">
            <span>Rate</span>
            <span className="ww-calc__box">
              <input readOnly aria-label="Rate" value={apy === undefined ? "—" : apyPercent(apy)} />
              <small>current APY</small>
            </span>
          </label>
        )}
      </div>
      <div className="ww-calc__horizon" role="group" aria-label="Horizon">
        {(detailed ? CALCULATOR_HORIZONS : CALCULATOR_HORIZONS.slice(0, 3)).map((h) => (
          <button
            key={h}
            type="button"
            className="zkm-btn-reset"
            aria-pressed={horizon === h}
            onClick={() => setHorizon(h)}
          >
            {years(h)}
          </button>
        ))}
      </div>
      <div className="ww-calc__result">
        <small>
          {detailed
            ? `In ${years(horizon)} you'd have`
            : `In ${years(horizon)} at ${rateLabel}, compounding daily`}
        </small>
        <b data-testid="calculator-total">{whole(last.balance)}</b>
        {detailed ? (
          <span className="ww-calc__legend">
            <i data-kind="added" /> You add {whole(last.added)}
            <i data-kind="earned" /> You earn {whole(last.earned)}
          </span>
        ) : (
          <span>
            {whole(last.added)} added · <em>{whole(last.earned)} earned</em>
          </span>
        )}
      </div>
      {detailed ? (
        <>
          <div
            className="ww-calc__bars"
            role="img"
            aria-label={`Balance by year over ${years(horizon)}`}
          >
            {rows.map((row) => (
              <div
                className="ww-calc__bar"
                key={row.year}
                style={{ height: `${(100 * row.balance) / peak}%` }}
              >
                <span>{whole(row.balance)}</span>
                <i data-kind="earned" style={{ flexGrow: row.earned }} />
                <i data-kind="added" style={{ flexGrow: row.added }} />
                <small>Year {row.year}</small>
              </div>
            ))}
          </div>
          <table className="ww-calc__table">
            <thead>
              <tr>
                <th>Year</th>
                <th>Added</th>
                <th>Earned</th>
                <th>Balance</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.year}>
                  <td>Year {row.year}</td>
                  <td>{whole(row.added)}</td>
                  <td>
                    <em>+{whole(row.earned)}</em>
                  </td>
                  <td>{whole(row.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="ww-sheet__note">
            Projection assumes {rateLabel} holds and rewards compound daily. The rate is variable,
            so real earnings will differ.
          </p>
        </>
      ) : (
        <div className="ww-calc__split" aria-hidden>
          <i style={{ width: `${(100 * last.added) / peak}%` }} />
        </div>
      )}
      <PrimaryGradientButton
        title={`Move ${whole(start)} to Savings`}
        isDisabled={start <= 0}
        onClick={() => onMove(start)}
        style={{ width: "100%" }}
      />
    </div>
  )
}

/** The calculator's year-by-year sheet. `onMove` carries the start amount into a move. */
export function EarningsCalculatorSheet({
  apy,
  onMove,
  onClose,
}: {
  apy: number | undefined
  onMove: (amount: number) => void
  onClose: () => void
}) {
  return (
    <Modal
      variant="bare"
      label="Earnings calculator"
      className="ww-deposit-warning ww-sheet--detail ww-savings-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <GradientText size={24} weight={700}>
        Earnings calculator
      </GradientText>
      <EarningsCalculator apy={apy} detailed onMove={onMove} />
    </Modal>
  )
}
