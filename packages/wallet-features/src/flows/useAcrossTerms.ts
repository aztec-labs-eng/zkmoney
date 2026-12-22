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

export const ACROSS_TERMS: TermsRow = {
  id: "across",
  words: { terms: [{ url: ACROSS_TERMS_URL }, { url: ACROSS_PRIVACY_URL }], version: "2026-10-21" },
}

export interface AcrossTermsState {
  remembered: boolean
  ticked: boolean
  setTicked: (ticked: boolean) => void
  accepted: boolean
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
