import type { ReactNode } from "react"
import { GradientText, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../Modal"
import copy from "./flow.copy"
import styles from "./flow.module.css"

/** One step of a flow inside `ModalSteps`: the sheet with its close button, and back where set. */
export function FlowCard({
  label,
  onBack,
  onClose,
  crumb,
  children,
}: {
  label: string
  onBack?: () => void
  onClose: () => void
  /** Shown between the corner buttons, over the step. */
  crumb?: ReactNode
  children: ReactNode
}) {
  return (
    <Modal
      variant="bare"
      label={label}
      className={`ww-deposit-warning ww-deposit-sheet ${styles.step}`}
      onClose={onClose}
    >
      {onBack && (
        <div className="ww-deposit-warning__back">
          <TopNavIconButton icon="chevron-left" ariaLabel={copy.back} onClick={onBack} />
        </div>
      )}
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      {crumb}
      {children}
    </Modal>
  )
}

export function FlowHead({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="ww-deposit-sheet__head">
      <GradientText size={24} weight={700}>
        {title}
      </GradientText>
      {subtitle && <p>{subtitle}</p>}
    </div>
  )
}
