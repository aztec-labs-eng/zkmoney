import { useState } from "react"
import copy from "@obsidion/wallet-features/across/AcrossTerms/AcrossTerms.copy"
import {
  ACROSS_PRIVACY_URL,
  ACROSS_TERMS_URL,
  type AcrossTermsState,
} from "@obsidion/wallet-features/flows/across/useAcrossTerms"
import { fmtNodes } from "../../../lib/fmt"
import { TERMS_URL } from "../../../lib/links"
import { InfoButton } from "../InfoButton/InfoButton"
import { Modal } from "../Modal"
import styles from "./AcrossTerms.module.css"

const link = (href: string, text: string) => (
  <a href={href} target="_blank" rel="noreferrer">
    {text}
  </a>
)

const policyLinks = () =>
  fmtNodes(copy.links, {
    acrossTerms: link(ACROSS_TERMS_URL, copy.acrossTerms),
    acrossPrivacy: link(ACROSS_PRIVACY_URL, copy.acrossPrivacyFull),
  })

/** What Across is, from the info button beside "Powered by Across". */
export function AboutAcrossSheet({ onClose }: { onClose: () => void }) {
  return (
    <Modal title={copy.about.title} onClose={onClose}>
      <div className={styles.about} data-testid="about-across-sheet">
        <p className="ww-sheet__note">{copy.about.body}</p>
        <p className={styles.links}>{policyLinks()}</p>
      </div>
    </Modal>
  )
}

/**
 * Across's attribution on a review that moves money through Across, and until the account
 * accepted its terms, the terms and the box that accepts them. The review's button waits for
 * `terms.accepted`.
 */
export function AcrossTerms({ terms }: { terms: AcrossTermsState }) {
  const [about, setAbout] = useState(false)
  return (
    <div className={styles.terms} data-testid="across-terms">
      <p className={styles.powered}>
        <b>{copy.powered}</b>
        <InfoButton
          label={copy.aboutLabel}
          outline
          testId="across-about"
          onClick={() => setAbout(true)}
        />
      </p>
      {terms.remembered ? (
        <p className={styles.links}>{policyLinks()}</p>
      ) : (
        <>
          <div className={styles.text} tabIndex={0} aria-label={copy.powered}>
            <p>{copy.carriedOut}</p>
            <p>{copy.refunds}</p>
            <p>
              {fmtNodes(copy.governed, {
                zkMoneyTerms: link(TERMS_URL, copy.zkMoneyTerms),
                acrossTerms: link(ACROSS_TERMS_URL, copy.acrossTerms),
                acrossPrivacy: link(ACROSS_PRIVACY_URL, copy.acrossPrivacy),
              })}
            </p>
          </div>
          <label className={`ww-deposit-warning__again ${styles.accept}`}>
            <input
              type="checkbox"
              checked={terms.ticked}
              data-testid="across-terms-accept"
              onChange={(e) => terms.setTicked(e.target.checked)}
            />
            {copy.accept}
          </label>
        </>
      )}
      {about && <AboutAcrossSheet onClose={() => setAbout(false)} />}
    </div>
  )
}
