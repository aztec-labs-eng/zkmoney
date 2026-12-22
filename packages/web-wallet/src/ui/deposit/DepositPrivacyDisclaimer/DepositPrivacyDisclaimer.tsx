import type { ReactNode } from "react"
import { InfoBox, PrimaryGradientButton } from "@obsidion/web-ds"
import { CornerButton } from "../../parts/flow/CornerButton/CornerButton"
import { Modal } from "../../parts/Modal"
import depositCopy from "@obsidion/wallet-features/deposit/DepositScreen/DepositScreen.copy"
import copy from "@obsidion/wallet-features/deposit/DepositPrivacyDisclaimer/DepositPrivacyDisclaimer.copy"
import styles from "./DepositPrivacyDisclaimer.module.css"

export function DepositPrivacyDisclaimer({
  rows,
  onContinue,
  onBack,
  onClose,
}: {
  rows: ReactNode
  onContinue: () => void
  onBack?: () => void
  onClose: () => void
}) {
  return (
    <Modal
      variant="bare"
      className="ww-deposit-warning ww-deposit-sheet ww-deposit-disclaimer"
      label={copy.title}
      onClose={onClose}
    >
      {onBack && (
        <div className="ww-deposit-warning__back">
          <CornerButton kind="back" onClick={onBack} />
        </div>
      )}
      <div className="ww-deposit-warning__close">
        <CornerButton kind="close" onClick={onClose} />
      </div>
      <div className="ww-deposit-sheet__head">
        <span className={`ww-deposit-coin__icon ${styles.icon}`} aria-hidden>
          {copy.glyph}
        </span>
        <div className={styles.text}>
          <h2>{copy.title}</h2>
          <p className={styles.body}>{copy.body}</p>
        </div>
      </div>
      <div className={styles.facts}>
        <div className="ww-deposit-coin__rows">{rows}</div>
        <InfoBox title={depositCopy.info.lossTitle}>{depositCopy.info.lossBody}</InfoBox>
      </div>
      <PrimaryGradientButton
        title={copy.continue}
        testId="deposit-privacy-continue"
        onClick={onContinue}
        className="ww-deposit-sheet__cta"
      />
    </Modal>
  )
}
