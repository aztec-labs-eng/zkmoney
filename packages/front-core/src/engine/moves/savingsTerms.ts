import type { Database } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

/**
 * The terms this account accepted for one Savings vault: `terms` is the URLs of the provider's
 * terms pages, so a profile that links new terms asks again. zk.money's own terms are not in it.
 */
export interface SavingsTermsAcceptance {
  vault: string
  terms: string
}

/** A vault as its row names it: its id, and the profile's links to its provider's terms. */
interface TermsRow {
  id: string
  words?: { terms: readonly { url: string }[] }
}

const termsKey = (words: NonNullable<TermsRow["words"]>) =>
  words.terms.map(({ url }) => url).join(" ")

/** Whether the account accepted the terms `row` links now, from the loaded acceptances. */
export const termsAccepted = (
  records: readonly SavingsTermsAcceptance[],
  row: TermsRow | undefined,
): boolean => {
  const words = row?.words
  return !!words && records.some((r) => r.vault === row.id && r.terms === termsKey(words))
}

/** The vault's next acceptance; undefined when the same terms are saved already. */
export const savingsTermsTransition = (
  current: SavingsTermsAcceptance | undefined,
  next: SavingsTermsAcceptance,
): SavingsTermsAcceptance | undefined => (current?.terms === next.terms ? undefined : next)

/** The Savings vault terms this account accepted, so a move in asks once per vault and terms. */
export interface SavingsTerms {
  readonly view: ReadonlyStore<RecordSet<SavingsTermsAcceptance>>
  /** Saves that the account accepted the terms `row` links; a row with none saves nothing. */
  accept(row: TermsRow): Promise<void>
}

export function createSavingsTerms({ db }: { db: Database }): SavingsTerms {
  const store = persistentStore<SavingsTermsAcceptance>(db, {
    prefix: "acct/savingsTerms",
    version: 1,
    id: (r) => r.vault,
    load: "all",
  })
  return {
    view: store.view,
    async accept({ id, words }) {
      if (!words) return
      const next = { vault: id, terms: termsKey(words) }
      await store.apply(id, (current) => savingsTermsTransition(current, next))
    },
  }
}
