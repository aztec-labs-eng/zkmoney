import type { ReactNode } from "react"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"

/** The one rule of a private deposit, shown before an address is handed out. */
export function DepositPrivacyDisclaimer({
  crumb,
  rows,
  onContinue,
  onBack,
  onClose,
}: {
  /** A flow's network and coin over the sheet. */
  crumb?: ReactNode
  /** The minimum, fee and limit rows. */
  rows: ReactNode
  onContinue: () => void
  onBack?: () => void
  onClose: () => void
}) {
  return (
    <Modal
      variant="bare"
      className="ww-deposit-warning ww-deposit-sheet ww-deposit-disclaimer"
      label="Deposit privately"
      onClose={onClose}
    >
      {onBack && (
        <div className="ww-deposit-warning__back">
          <TopNavIconButton icon="chevron-left" ariaLabel="Back" onClick={onBack} />
        </div>
      )}
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      {crumb}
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
      <PrimaryGradientButton
        title="Continue"
        testId="deposit-privacy-continue"
        onClick={onContinue}
        className="ww-deposit-sheet__cta"
      />
    </Modal>
  )
}
