import {
  termsAtDates,
  termsStanding,
  type QueryEntry,
  type Session,
  type TermsDates,
  type TermsRow,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useState } from "react"
import { acceptTerms, useTermsDates } from "./useTermsDates"

export const ACROSS_TERMS_URL = "https://across.to/terms-of-service"
export const ACROSS_PRIVACY_URL = "https://across.to/privacy-policy"

/**
 * Across's terms, which Across's API terms (clause 1.4) require an account to accept before its
 * first transfer through Across. `version` is the date Across's terms carried when this build was
 * cut; a later date that zkmoney-api reads on Across's pages asks again.
 */
export const ACROSS_TERMS: TermsRow = {
  id: "across",
  words: { terms: [{ url: ACROSS_TERMS_URL }, { url: ACROSS_PRIVACY_URL }], version: "2026-10-21" },
}

/** Whether a transfer through Across may go, and the box that accepts its terms. */
export interface AcrossTermsState {
  /** The account accepted these terms before, so the box hides. */
  remembered: boolean
  /** The date of the terms Across updated to, when the account accepted an earlier one. */
  updated?: string
  ticked: boolean
  setTicked: (ticked: boolean) => void
  /** Remembered, or ticked now. */
  accepted: boolean
  /** Keeps the acceptance, as the transfer is sent. A failed save asks again next time. */
  save: () => Promise<void>
}

export function useAcrossTerms({
  termsAcceptances,
  page,
}: Pick<Session, "termsAcceptances"> & {
  page: { termsDates: QueryEntry<TermsDates> }
}): AcrossTermsState {
  const terms = termsAtDates(ACROSS_TERMS, useTermsDates(page))
  const standing = useStore(termsAcceptances.view, ({ records }) => termsStanding(records, terms))
  const [ticked, setTicked] = useState(false)
  const remembered = standing === "accepted"
  return {
    remembered,
    ...(standing === "updated" && { updated: terms.words?.version }),
    ticked,
    setTicked,
    accepted: remembered || ticked,
    save: async () => {
      if (!remembered) await acceptTerms({ termsAcceptances, page }, terms)
    },
  }
}
