import {
  bestEffort,
  termsAccepted,
  type Session,
  type TermsRow,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useState } from "react"

export const ACROSS_TERMS_URL = "https://across.to/terms-of-service"
export const ACROSS_PRIVACY_URL = "https://across.to/privacy-policy"

/**
 * Across's terms, which Across's API terms (clause 1.4) require an account to accept before its
 * first transfer through Across. `version` is the date Across's terms carry, so new terms ask again.
 */
export const ACROSS_TERMS: TermsRow = {
  id: "across",
  words: { terms: [{ url: ACROSS_TERMS_URL }, { url: ACROSS_PRIVACY_URL }], version: "2026-10-21" },
}

/** Whether a transfer through Across may go, and the box that accepts its terms. */
export interface AcrossTermsState {
  /** The account accepted these terms before, so the box hides. */
  remembered: boolean
  ticked: boolean
  setTicked: (ticked: boolean) => void
  /** Remembered, or ticked now. */
  accepted: boolean
  /** Keeps the acceptance, as the transfer is sent. A failed save asks again next time. */
  save: () => Promise<void>
}

export function useAcrossTerms({
  termsAcceptances,
}: Pick<Session, "termsAcceptances">): AcrossTermsState {
  const remembered = useStore(termsAcceptances.view, ({ records }) =>
    termsAccepted(records, ACROSS_TERMS),
  )
  const [ticked, setTicked] = useState(false)
  return {
    remembered,
    ticked,
    setTicked,
    accepted: remembered || ticked,
    save: async () => {
      if (!remembered) await bestEffort("unknown", termsAcceptances.accept(ACROSS_TERMS))
    },
  }
}
