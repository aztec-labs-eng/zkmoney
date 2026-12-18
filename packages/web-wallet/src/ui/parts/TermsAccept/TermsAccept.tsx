import type { ReactNode } from "react"
import styles from "./TermsAccept.module.css"

/**
 * A provider's terms on a review and the box that accepts them, in one type and box for Savings'
 * vaults and for Across. The box hides once the account `remembered` accepting them, and
 * `notice` above it says why it asks again.
 */
export function TermsAccept({
  title,
  terms,
  notice,
  accept,
  remembered,
  accepted,
  onChange,
  testId,
  boxTestId,
}: {
  /** Whose terms these are, above them, as "Powered by Across". */
  title?: ReactNode
  /** The note above the box, with its links. */
  terms?: ReactNode
  /** Why the box shows again, such as the provider updating its terms. */
  notice?: ReactNode
  /** The box's label. */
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
      {!remembered && notice && (
        <p className={`ww-sheet__note ${styles.notice}`} data-testid={`${testId}-notice`}>
          {notice}
        </p>
      )}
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
