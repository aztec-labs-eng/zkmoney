import { fmt } from "../../../lib/fmt"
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

/**
 * The acceptance a move into Savings needs before it can be confirmed: the terms, and one box. A
 * vault position names its own risks, from its profile entry.
 */
export function SavingsTermsAccept({
  accepted,
  onChange,
  riskText,
}: {
  accepted: boolean
  onChange: (accepted: boolean) => void
  riskText?: string
}) {
  return (
    <div className={styles.terms}>
      <p className="ww-sheet__note">
        {copy.governedBy}
        {link(SAVINGS_TERMS.zkMoney, copy.termsOfUse)}
        {riskText === undefined ? (
          <>
            {copy.skys}
            {link(SAVINGS_TERMS.sky, copy.termsOfUse)}
            {copy.and}
            {link(SAVINGS_TERMS.skyRisks, copy.userRisks)}
            {copy.acknowledge}
          </>
        ) : (
          fmt(copy.vaultRisk, { riskText })
        )}
      </p>
      <label className={`ww-deposit-warning__again ${styles.accept}`}>
        <input type="checkbox" checked={accepted} onChange={(e) => onChange(e.target.checked)} />
        {copy.accept}
      </label>
    </div>
  )
}
