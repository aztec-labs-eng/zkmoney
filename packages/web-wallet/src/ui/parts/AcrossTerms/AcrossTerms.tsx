import { useState } from "react"
import { GradientText } from "@obsidion/web-ds"
import {
  ACROSS_PRIVACY_URL,
  ACROSS_TERMS_URL,
  type AcrossTermsState,
} from "@obsidion/wallet-features/flows/useAcrossTerms"
import { fmtNodes } from "../../../lib/fmt"
import { TERMS_URL } from "../../../lib/links"
import { CornerButton } from "../flow/CornerButton/CornerButton"
import { InfoButton } from "../InfoButton/InfoButton"
import { Modal } from "../Modal"
import { TermsAccept } from "../TermsAccept/TermsAccept"
import copy from "./AcrossTerms.copy"

/** The section of zk.money's Terms of Use that covers transfers through Across. */
const ACROSS_SECTION_URL = `${TERMS_URL}#cross-chain-transfers-through-across`

const link = (href: string, text: string) => (
  <a href={href} target="_blank" rel="noreferrer">
    {text}
  </a>
)

const policyLinks = () =>
  fmtNodes(copy.links, {
    acrossTerms: link(ACROSS_TERMS_URL, copy.acrossTerms),
    acrossPrivacy: link(ACROSS_PRIVACY_URL, copy.acrossPrivacy),
  })

/** What Across is, from the info button beside "Powered by Across", as the fee's sheet is drawn. */
export function AboutAcrossSheet({ onClose }: { onClose: () => void }) {
  return (
    <Modal
      variant="bare"
      label={copy.about.title}
      className="ww-deposit-warning ww-deposit-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <CornerButton kind="close" onClick={onClose} />
      </div>
      <div className="ww-deposit-sheet__head" data-testid="about-across-sheet">
        <GradientText size={24} weight={700}>
          {copy.about.title}
        </GradientText>
        <p>{copy.about.body}</p>
        <p>{policyLinks()}</p>
      </div>
    </Modal>
  )
}

/**
 * Across's attribution on a review that moves money through Across, and until the account
 * accepted its terms, the box that accepts them. The review's button waits for `terms.accepted`.
 */
export function AcrossTerms({ terms }: { terms: AcrossTermsState }) {
  const [about, setAbout] = useState(false)
  return (
    <>
      <TermsAccept
        testId="across-terms"
        boxTestId="across-terms-accept"
        title={
          <>
            {copy.powered}
            <InfoButton
              label={copy.aboutLabel}
              outline
              testId="across-about"
              onClick={() => setAbout(true)}
            />
          </>
        }
        // The box's label links the terms; once accepted, the links stand alone.
        terms={terms.remembered ? policyLinks() : undefined}
        accept={fmtNodes(copy.accept, {
          acrossTerms: link(ACROSS_TERMS_URL, copy.acrossTerms),
          zkMoneyTerms: link(ACROSS_SECTION_URL, copy.zkMoneyTerms),
          acrossPrivacy: link(ACROSS_PRIVACY_URL, copy.acrossPrivacy),
        })}
        remembered={terms.remembered}
        accepted={terms.ticked}
        onChange={terms.setTicked}
      />
      {about && <AboutAcrossSheet onClose={() => setAbout(false)} />}
    </>
  )
}
