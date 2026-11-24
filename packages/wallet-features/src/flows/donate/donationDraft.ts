/** The creator's draft: an Ethereum address, a title and optional terms, as a link would carry them. */
import { donationTermsUrl, donationTitle, type DonationLink } from "@obsidion/sdk"
import { getAddress, isAddress, zeroAddress } from "viem"

export interface DonationDraft {
  address: string
  title: string
  terms: string
}

/** The link the draft makes, and which of its fields can't go in one. */
export interface DonationDraftCheck {
  link?: DonationLink
  wrong: { address: boolean; title: boolean; terms: boolean }
}

export function selectDonationDraft(draft: DonationDraft): DonationDraftCheck {
  const address = draft.address.trim()
  const recipient =
    isAddress(address) && getAddress(address) !== zeroAddress ? getAddress(address) : undefined
  const title = donationTitle(draft.title.trim())
  const typedTerms = draft.terms.trim()
  const terms = typedTerms ? donationTermsUrl(typedTerms) : undefined
  const wrong = { address: !recipient, title: title === undefined, terms: !!typedTerms && !terms }
  if (!recipient || title === undefined || wrong.terms) return { wrong }
  return { link: { recipient, title, ...(terms ? { terms } : {}) }, wrong }
}
