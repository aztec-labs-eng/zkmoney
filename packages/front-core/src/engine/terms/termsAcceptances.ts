import type { Database } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

/**
 * Third-party terms this account accepted: a Savings vault's provider's, or a bridge's such as
 * Across's. `terms` keys the pages and version accepted, so new terms ask again. zk.money's own
 * terms are not in it.
 */
export interface TermsAcceptance {
  /** Whose terms: a vault's id, or a bridge's. The field keeps the name Savings first saved. */
  vault: string
  terms: string
}

/** Terms as a caller names them: whose they are, their pages, and the version they carry. */
export interface TermsRow {
  id: string
  words?: { terms: readonly { url: string }[]; version?: string }
}

const termsKey = ({ terms, version }: NonNullable<TermsRow["words"]>) =>
  [...terms.map(({ url }) => url), ...(version ? [`@${version}`] : [])].join(" ")

/** Whether the account accepted the terms `row` names now, from the loaded acceptances. */
export const termsAccepted = (
  records: readonly TermsAcceptance[],
  row: TermsRow | undefined,
): boolean => {
  const words = row?.words
  return !!words && records.some((r) => r.vault === row.id && r.terms === termsKey(words))
}

/** The next acceptance; undefined when the same terms are saved already. */
export const termsAcceptanceTransition = (
  current: TermsAcceptance | undefined,
  next: TermsAcceptance,
): TermsAcceptance | undefined => (current?.terms === next.terms ? undefined : next)

/** The third-party terms this account accepted, so each set asks once until it changes. */
export interface TermsAcceptances {
  readonly view: ReadonlyStore<RecordSet<TermsAcceptance>>
  /** Saves that the account accepted the terms `row` names; a row with none saves nothing. */
  accept(row: TermsRow): Promise<void>
}

export function createTermsAcceptances({ db }: { db: Database }): TermsAcceptances {
  const store = persistentStore<TermsAcceptance>(db, {
    // The prefix Savings first saved under, so its acceptances carry over.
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
      await store.apply(id, (current) => termsAcceptanceTransition(current, next))
    },
  }
}
