/** The box a donor ticks to agree to the link's terms before Donate; none when it has no terms. */
import type { DonationLink } from "@obsidion/sdk"
import { fmtNodes } from "../../../lib/fmt"
import shared from "../donate.copy"
import copy from "./TermsAccept.copy"
import styles from "./TermsAccept.module.css"

export function TermsAccept({
  link,
  accepted,
  onChange,
}: {
  link: DonationLink
  accepted: boolean
  onChange: (accepted: boolean) => void
}) {
  if (!link.terms) return null
  return (
    <label className={`ww-deposit-warning__again ${styles.accept}`} data-testid="donate-terms">
      <input type="checkbox" checked={accepted} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {fmtNodes(copy.accept, {
          terms: (
            <a href={link.terms} target="_blank" rel="noopener noreferrer">
              {shared.terms}
            </a>
          ),
        })}
      </span>
    </label>
  )
}
