import type { Database } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

export interface TermsAcceptance {
  vault: string
  terms: string
}

export interface TermsRow {
  id: string
  words?: { terms: readonly { url: string }[]; version?: string }
}

const termsKey = ({ terms, version }: NonNullable<TermsRow["words"]>) =>
  [...terms.map(({ url }) => url), ...(version ? [`@${version}`] : [])].join(" ")

export const termsAccepted = (
  records: readonly TermsAcceptance[],
  row: TermsRow | undefined,
): boolean => {
  const words = row?.words
  return !!words && records.some((r) => r.vault === row.id && r.terms === termsKey(words))
}

export const termsAcceptanceTransition = (
  current: TermsAcceptance | undefined,
  next: TermsAcceptance,
): TermsAcceptance | undefined => (current?.terms === next.terms ? undefined : next)

export interface TermsAcceptances {
  readonly view: ReadonlyStore<RecordSet<TermsAcceptance>>
  accept(row: TermsRow): Promise<void>
}

export function createTermsAcceptances({ db }: { db: Database }): TermsAcceptances {
  const store = persistentStore<TermsAcceptance>(db, {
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
