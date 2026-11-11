import { fmtNodes } from "../../../lib/fmt"
import copy from "./SavingsTerms.copy"
import styles from "./SavingsTerms.module.css"

/** Where Savings' terms live: ours, then Sky's, whose vault holds the funds. */
export const SAVINGS_TERMS = {
  zkMoney: "https://docs.zk.money/terms",
  sky: "https://docs.sky.money/legal/skybase-international/terms-of-use",
  skyRisks: "https://docs.sky.money/legal/skybase-international/user-risks",
}

const link = (href: string, text: string) => (
  <a href={href} target="_blank" rel="noreferrer">
    {text}
  </a>
)

/** The acceptance a move into Savings needs before it can be confirmed: the terms, and one box. */
export function SavingsTermsAccept({
  accepted,
  onChange,
}: {
  accepted: boolean
  onChange: (accepted: boolean) => void
}) {
  return (
    <div className={styles.terms} data-testid="savings-terms">
      <p className="ww-sheet__note">
        {fmtNodes(copy.terms, {
          zkMoney: link(SAVINGS_TERMS.zkMoney, copy.termsOfUse),
          sky: link(SAVINGS_TERMS.sky, copy.termsOfUse),
          skyRisks: link(SAVINGS_TERMS.skyRisks, copy.userRisks),
        })}
      </p>
      <label className={`ww-deposit-warning__again ${styles.accept}`}>
        <input type="checkbox" checked={accepted} onChange={(e) => onChange(e.target.checked)} />
        {copy.accept}
      </label>
    </div>
  )
}
