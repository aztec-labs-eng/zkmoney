import { fmt } from "../../../lib/fmt"
import copy from "./MoveTerms.copy"
import styles from "./MoveTerms.module.css"

const TERMS_URL = "https://docs.zk.money/terms"

/**
 * The acceptance a move in needs before it can be confirmed: the terms, and one box. A holding
 * names its own risks, from its profile entry.
 */
export function MoveTermsAccept({
  governedBy,
  accepted,
  onChange,
  riskText,
}: {
  /** The product's words that open the terms line. */
  governedBy: string
  accepted: boolean
  onChange: (accepted: boolean) => void
  riskText?: string
}) {
  return (
    <div className={styles.terms}>
      <p className="ww-sheet__note">
        {governedBy}
        <a href={TERMS_URL} target="_blank" rel="noreferrer">
          {copy.termsOfUse}
        </a>
        {riskText === undefined ? copy.acknowledge : fmt(copy.vaultRisk, { riskText })}
      </p>
      <label className={`ww-deposit-warning__again ${styles.accept}`}>
        <input type="checkbox" checked={accepted} onChange={(e) => onChange(e.target.checked)} />
        {copy.accept}
      </label>
    </div>
  )
}
