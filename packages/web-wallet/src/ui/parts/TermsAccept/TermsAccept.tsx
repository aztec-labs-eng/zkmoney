import type { ReactNode } from "react"
import styles from "./TermsAccept.module.css"

export function TermsAccept({
  title,
  terms,
  accept,
  remembered,
  accepted,
  onChange,
  testId,
  boxTestId,
}: {
  title?: ReactNode
  terms?: ReactNode
  accept: ReactNode
  remembered: boolean
  accepted: boolean
  onChange: (accepted: boolean) => void
  testId: string
  boxTestId?: string
}) {
  return (
    <div className={styles.terms} data-testid={testId}>
      {title && <p className={styles.title}>{title}</p>}
      {terms && <p className={`ww-sheet__note ${styles.note}`}>{terms}</p>}
      {!remembered && (
        <label className={`ww-deposit-warning__again ${styles.accept}`}>
          <input
            type="checkbox"
            checked={accepted}
            data-testid={boxTestId}
            onChange={(e) => onChange(e.target.checked)}
          />
          <span>{accept}</span>
        </label>
      )}
    </div>
  )
}
