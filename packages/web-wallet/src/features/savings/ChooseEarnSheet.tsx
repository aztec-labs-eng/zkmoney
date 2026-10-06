import { useState } from "react"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { apyPercent } from "./EarningsCalculator"

/** The options the frames list beside Sky; none of these is live. */
export const COMING_EARN_OPTIONS = [
  {
    id: "eth",
    glyph: "Ξ",
    name: "ETH staking",
    rate: "~3.1% APY",
    terms: "ETH · liquid staking · 1 to 3 day exit",
    risk: "ETH price exposure · slashing risk",
  },
  {
    id: "btc",
    glyph: "₿",
    name: "BTC yield",
    rate: "~3.0% APY",
    terms: "BTC · lending markets · withdraw any time",
    risk: "BTC price exposure · borrower risk",
  },
  {
    id: "usdc",
    glyph: "$",
    name: "USDC lending",
    rate: "3.4% APY",
    terms: "USDC · Aave · withdraw any time · stable value",
    risk: "Low volatility · smart contract risk",
  },
] as const

/** One live vault, three to come. The Notify me switches remember a wish for this page only. */
export function ChooseEarnSheet({
  apy,
  earning,
  onClose,
}: {
  apy: number | undefined
  /** The Savings value, as shown. */
  earning: string
  onClose: () => void
}) {
  const [notify, setNotify] = useState<Record<string, boolean>>({})
  return (
    <Modal
      variant="bare"
      label="Choose how to earn"
      className="ww-deposit-warning ww-sheet--detail ww-savings-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <GradientText size={24} weight={700}>
        Choose how to earn
      </GradientText>
      <p className="ww-sheet__note">
        One vault is live today. New savings go to the option you pick here. Get notified when the
        others open.
      </p>
      <div className="ww-savings-options">
        <div className="ww-savings-option" data-active>
          <span className="ww-savings__glyph" aria-hidden>
            $
          </span>
          <span className="ww-savings-option__text">
            <b>
              USDS Savings Rate <em>{apy === undefined ? "" : `${apyPercent(apy)} APY`}</em>
            </b>
            <small>USDS · Sky · withdraw any time · stable value</small>
            <small>Low volatility · smart contract and peg risk</small>
          </span>
          <span className="ww-savings-option__side">
            <span className="ww-pill ww-pill--green">Active ✓</span>
            <small>{earning} earning</small>
          </span>
        </div>
        {COMING_EARN_OPTIONS.map((option) => (
          <div className="ww-savings-option" key={option.id}>
            <span className="ww-savings__glyph" aria-hidden>
              {option.glyph}
            </span>
            <span className="ww-savings-option__text">
              <b>
                {option.name} <em>{option.rate}</em>
              </b>
              <small>{option.terms}</small>
              <small>{option.risk}</small>
            </span>
            <span className="ww-savings-option__side">
              <span className="ww-pill ww-pill--muted">Coming soon</span>
              <label>
                Notify me
                <input
                  type="checkbox"
                  role="switch"
                  checked={!!notify[option.id]}
                  onChange={(e) => setNotify({ ...notify, [option.id]: e.target.checked })}
                />
              </label>
            </span>
          </div>
        ))}
      </div>
      <p className="ww-sheet__note">
        Rates are variable and shown after zk.money fees. Each option carries different risks. Read
        the details before moving funds.
      </p>
      <PrimaryGradientButton
        title="Keep USDS Savings Rate"
        onClick={onClose}
        style={{ width: "100%" }}
      />
    </Modal>
  )
}
