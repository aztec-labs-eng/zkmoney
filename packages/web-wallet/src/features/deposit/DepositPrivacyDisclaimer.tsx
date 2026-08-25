import { useState } from "react"
import { GradientText, TopNavIconButton } from "@obsidion/web-ds"

const HIDE_KEY = "webwallet.hide-deposit-privacy-disclaimer"

export function isDepositPrivacyDisclaimerHidden(): boolean {
  return localStorage.getItem(HIDE_KEY) === "true"
}

/** Explains the fresh-address-per-deposit model on arrival at the deposit screen. */
export function DepositPrivacyDisclaimer({
  handle,
  onClose,
}: {
  handle?: string
  onClose: () => void
}) {
  const [dontShowAgain, setDontShowAgain] = useState(true)

  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div
        className="ww-modal ww-deposit-warning ww-deposit-disclaimer"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ww-deposit-warning__close">
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>
        <span className="ww-deposit__connect-icon ww-deposit-disclaimer__icon">?</span>
        <GradientText size={24} weight={700}>
          Deposits
          <br />
          private by default
        </GradientText>
        <p className="ww-deposit-disclaimer__body">
          You get a <b>fresh address</b> each deposit. Nothing links it to{" "}
          {handle ? `@${handle}.zk.money` : "your @tag"}, or to your other deposits.
        </p>
        <label className="ww-deposit-warning__again">
          <input
            type="checkbox"
            checked={dontShowAgain}
            onChange={(e) => setDontShowAgain(e.target.checked)}
          />
          Don't show this again
        </label>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-deposit__btn"
          onClick={() => {
            if (dontShowAgain) localStorage.setItem(HIDE_KEY, "true")
            onClose()
          }}
        >
          Got it!
        </button>
      </div>
    </div>
  )
}
