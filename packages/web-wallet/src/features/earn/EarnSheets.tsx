import { useState, type CSSProperties, type ReactNode } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { decimalInput, parseAmount, usdBalance } from "../../ui/format"
import { APY_LABEL, projectLumpSum, usdCompact } from "./earnMath"
import type { EarnView } from "./useEarn"

function Sheet({
  title,
  onClose,
  children,
}: {
  title: string
  onClose: () => void
  children: ReactNode
}) {
  return (
    <Modal variant="bare" label={title} className="ww-earn-sheet" onClose={onClose}>
      <div className="ww-earn-sheet__head">
        {title}
        <button
          type="button"
          className="zkm-btn-reset ww-earn-sheet__close"
          aria-label="Close"
          onClick={onClose}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            aria-hidden
          >
            <path d="M2 2l10 10M12 2L2 12" />
          </svg>
        </button>
      </div>
      {children}
    </Modal>
  )
}

function Route({ from, to }: { from: string; to: string }) {
  return (
    <div className="ww-earn-sheet__route">
      <span>
        From
        <b>{from}</b>
      </span>
      <i aria-hidden>→</i>
      <span>
        To
        <b>{to}</b>
      </span>
    </div>
  )
}

/** The big amount with quick-fill chips; `max` is the balance the chips and the field cannot exceed. */
function Amount({
  value,
  onChange,
  chips,
  max,
}: {
  value: string
  onChange: (text: string) => void
  chips: number[]
  max: number
}) {
  const parsed = parseAmount(value)
  const maxText = String(Math.floor(max * 100) / 100)
  // Grouped for reading; the stored text stays plain so the amount helpers can parse it.
  const [whole, fraction] = value.split(".")
  const shown =
    whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction === undefined ? "" : `.${fraction}`)
  return (
    <div className="ww-earn-sheet__amount">
      <label>
        $
        <input
          aria-label="Amount"
          inputMode="decimal"
          data-autofocus
          value={shown}
          style={{ "--chars": `${Math.max(shown.length, 1)}ch` } as CSSProperties}
          onChange={(e) => onChange(decimalInput(e.target.value.replace(/,/g, "")))}
        />
      </label>
      <div className="ww-earn-sheet__quick">
        {chips.map((chip) => (
          <button
            key={chip}
            type="button"
            className="zkm-btn-reset ww-earn-chip"
            aria-pressed={parsed === chip}
            onClick={() => onChange(String(chip))}
          >
            {usdCompact(chip)}
          </button>
        ))}
        <button
          type="button"
          className="zkm-btn-reset ww-earn-chip"
          aria-pressed={value === maxText && max > 0}
          onClick={() => onChange(maxText)}
        >
          Max
        </button>
      </div>
    </div>
  )
}

const HORIZONS = [1, 10, 30]

export function AddFundsSheet({ earn, onClose }: { earn: EarnView; onClose: () => void }) {
  const [amount, setAmount] = useState("1000")
  const [monthly, setMonthly] = useState(false)
  const parsed = parseAmount(amount)
  const valid = parsed > 0
  const overspent = valid && parsed > earn.homeBalance
  return (
    <Sheet title="Add funds to Earn" onClose={onClose}>
      <Route from={`Home · ${usdBalance(String(earn.homeBalance))}`} to={`Earn · ${APY_LABEL}`} />
      <div className="ww-earn-sheet__freq" role="group" aria-label="Frequency">
        <button
          type="button"
          className="zkm-btn-reset"
          aria-pressed={!monthly}
          onClick={() => setMonthly(false)}
        >
          One time
        </button>
        <button
          type="button"
          className="zkm-btn-reset"
          aria-pressed={monthly}
          onClick={() => setMonthly(true)}
        >
          Every month
          <small>auto top-up on the 1st</small>
        </button>
      </div>
      <Amount value={amount} onChange={setAmount} chips={[100, 500, 1000]} max={earn.homeBalance} />
      <div className="ww-earn-sheet__proj">
        {HORIZONS.map((years) => {
          const total = valid ? projectLumpSum(parsed, years) : 0
          return (
            <span key={years}>
              {years} {years === 1 ? "year" : "years"}
              <b>{usdBalance(String(total))}</b>
              <em>+{usdBalance(String(valid ? total - parsed : 0))}</em>
            </span>
          )
        })}
      </div>
      {overspent && <p className="ww-earn-sheet__error">Home balance not enough</p>}
      <p className="ww-earn-sheet__note">
        Shows as a balance transfer in Activity. No fee. Withdraw back to Home any time.
      </p>
      <PrimaryGradientButton
        title={valid ? `Move ${usdCompact(parsed)} to Earn` : "Move funds to Earn"}
        isDisabled={!valid || overspent}
        onClick={() => {
          earn.addFunds(parsed, monthly ? parsed : 0)
          onClose()
        }}
        style={{ width: "100%" }}
      />
    </Sheet>
  )
}

export function WithdrawSheet({ earn, onClose }: { earn: EarnView; onClose: () => void }) {
  const max = Math.floor(earn.earnBalance * 100) / 100
  const [amount, setAmount] = useState(String(max))
  const parsed = parseAmount(amount)
  const valid = parsed > 0
  const overspent = valid && parsed > max
  return (
    <Sheet title="Withdraw to Home" onClose={onClose}>
      <Route
        from={`Earn · ${usdBalance(String(max))}`}
        to={`Home · ${usdBalance(String(earn.homeBalance))}`}
      />
      <Amount value={amount} onChange={setAmount} chips={[100, 500]} max={max} />
      <div className="ww-earn-sheet__earned">
        Yield earned while in Earn
        <b>+{usdBalance(String(Math.round(earn.totalRewards * 100) / 100))}</b>
      </div>
      {overspent && <p className="ww-earn-sheet__error">Earn balance not enough</p>}
      <p className="ww-earn-sheet__note">
        Lands in Home instantly and shows as a balance transfer in Activity.
      </p>
      <PrimaryGradientButton
        title={valid ? `Withdraw ${usdCompact(parsed)} to Home` : "Withdraw to Home"}
        isDisabled={!valid || overspent}
        onClick={() => {
          earn.withdrawFunds(parsed)
          onClose()
        }}
        style={{ width: "100%" }}
      />
    </Sheet>
  )
}
