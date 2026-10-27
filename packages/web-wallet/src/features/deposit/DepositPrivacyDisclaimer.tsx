import { useState, type ReactNode } from "react"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"

/** The one rule of a private deposit, agreed to before an address is handed out. */
export function DepositPrivacyDisclaimer({
  minimum,
  rows,
  onContinue,
  onClose,
}: {
  minimum: string
  /** The minimum, fee and limit rows. */
  rows: ReactNode
  onContinue: () => void
  onClose: () => void
}) {
  const [agreed, setAgreed] = useState(false)
  return (
    <Modal
      variant="bare"
      className="ww-deposit-warning ww-deposit-sheet ww-deposit-disclaimer"
      label="Deposit privately"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <div className="ww-deposit-sheet__head">
        <span className="ww-deposit-coin__icon ww-deposit-disclaimer__icon" aria-hidden>
          i
        </span>
        <GradientText size={24} weight={700}>
          Deposit privately
        </GradientText>
        <p className="ww-deposit-disclaimer__body">
          One rule keeps this deposit private: Use this address once and don&apos;t save it for
          later.
        </p>
      </div>
      <div className="ww-deposit-coin__rows">{rows}</div>
      <label className="ww-deposit-warning__again ww-deposit-disclaimer__agree">
        <input
          type="checkbox"
          checked={agreed}
          data-testid="deposit-privacy-agree"
          onChange={(e) => setAgreed(e.target.checked)}
        />
        I understand that I will only send to this address once, at least {minimum} USD.
      </label>
      <PrimaryGradientButton
        title="Continue"
        testId="deposit-privacy-continue"
        isDisabled={!agreed}
        onClick={onContinue}
        className="ww-deposit-sheet__cta"
      />
    </Modal>
  )
}
