import {
  bestEffort,
  termsAtDates,
  type QueryEntry,
  type Session,
  type TermsDates,
  type TermsRow,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/** The dates on the providers' terms pages once zkmoney-api has answered; undefined until then. */
export function useTermsDates(page: {
  termsDates: QueryEntry<TermsDates>
}): TermsDates | undefined {
  return useStore(page.termsDates, (state) => (state.status === "ready" ? state.value : undefined))
}

/**
 * Saves that the account accepted `shown`, the terms a review showed, at the newest of their
 * dates and those zkmoney-api reads now, so a review accepted before the dates landed saves the
 * date its pages carry. When zkmoney-api can't answer, it saves `shown`'s date.
 */
export async function acceptTerms(
  {
    termsAcceptances,
    page,
  }: Pick<Session, "termsAcceptances"> & { page: { termsDates: QueryEntry<TermsDates> } },
  shown: TermsRow,
): Promise<void> {
  const dates = await bestEffort("terms.unavailable", page.termsDates.read())
  await bestEffort("unknown", termsAcceptances.accept(termsAtDates(shown, dates)))
}
