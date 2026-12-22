import type { ReactNode } from "react"
import { GradientText } from "@obsidion/web-ds"
import { Modal } from "../../Modal"
import { CornerButton } from "../CornerButton/CornerButton"
import flowStyles from "../flow.module.css"
import { SheetHeader } from "../../SheetHeader/SheetHeader"
import styles from "./FlowCard.module.css"

export function FlowCard({
  label,
  title,
  titleAside,
  onBack,
  onClose,
  crumb,
  className,
  children,
}: {
  label: string
  title?: string
  titleAside?: ReactNode
  onBack?: () => void
  onClose: () => void
  crumb?: ReactNode
  className?: string
  children: ReactNode
}) {
  const cls = [
    "ww-deposit-warning ww-deposit-sheet",
    flowStyles.step,
    title && flowStyles.barred,
    className,
  ]
  return (
    <Modal variant="bare" label={label} className={cls.filter(Boolean).join(" ")} onClose={onClose}>
      {title ? (
        <div className={flowStyles.bar}>
          <SheetHeader
            align="start"
            corner
            title={<span className={styles.barTitle}>{title}</span>}
            lineHeight={30}
            aside={titleAside}
            onBack={onBack}
            onClose={onClose}
          />
        </div>
      ) : (
        <>
          {onBack && (
            <div className="ww-deposit-warning__back">
              <CornerButton kind="back" onClick={onBack} />
            </div>
          )}
          <div className="ww-deposit-warning__close">
            <CornerButton kind="close" onClick={onClose} />
          </div>
          {crumb}
        </>
      )}
      {children}
    </Modal>
  )
}

export function FlowHead({
  title,
  subtitle,
  below,
}: {
  title: string
  subtitle?: string
  below?: ReactNode
}) {
  return (
    <div className="ww-deposit-sheet__head">
      <GradientText size={24} weight={700}>
        {title}
      </GradientText>
      {below ?? (subtitle && <p>{subtitle}</p>)}
    </div>
  )
}
