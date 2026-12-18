import type { Database } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"
import type { TermsDates } from "./termsDates"

/**
 * Third-party terms this account accepted: a Savings vault's provider's, or a bridge's such as
 * Across's. `terms` keys the pages accepted and `version` the date they carried, so new pages or a
 * later date ask again. zk.money's own terms are not in it.
 */
export interface TermsAcceptance {
  /** Whose terms: a vault's id, or a bridge's. The field keeps the name Savings first saved. */
  vault: string
  terms: string
  /** The newest date the pages carried when accepted, YYYY-MM-DD. Absent before dates were kept. */
  version?: string
}

/**
 * Terms as a caller names them: whose they are, their pages, and the date they carry now when it is
 * known (YYYY-MM-DD).
 */
export interface TermsRow {
  id: string
  words?: { terms: readonly { url: string }[]; version?: string }
}

/**
 * The date an acceptance saved before dates were kept stands for: the day they started to be kept.
 * Such an account is asked again only for terms dated after it.
 */
export const UNDATED_ACCEPTANCE = "2026-12-18"

const termsKey = ({ terms }: NonNullable<TermsRow["words"]>) =>
  terms.map(({ url }) => url).join(" ")

const acceptedDate = (r: TermsAcceptance) => r.version ?? UNDATED_ACCEPTANCE

/**
 * `row` at the newest of the date it carries and the dates `dates` holds for its pages. Without a
 * date for any of them, `row` as it is.
 */
export function termsAtDates<R extends TermsRow>(
  row: R,
  dates: TermsDates | undefined,
): R & TermsRow
export function termsAtDates<R extends TermsRow>(
  row: R | undefined,
  dates: TermsDates | undefined,
): (R & TermsRow) | undefined
export function termsAtDates<R extends TermsRow>(
  row: R | undefined,
  dates: TermsDates | undefined,
): (R & TermsRow) | undefined {
  const words = row?.words
  if (!words || !dates) return row
  const version = words.terms.reduce<string | undefined>((newest, { url }) => {
    const date = Object.hasOwn(dates, url) ? dates[url] : undefined
    return date !== undefined && (newest === undefined || date > newest) ? date : newest
  }, words.version)
  return version === words.version ? row : { ...row, words: { ...words, version } }
}

/**
 * Where the account stands with the terms `row` names now: `accepted`; `updated`, when it
 * accepted the same pages at an earlier date; or `unaccepted`.
 */
export type TermsStanding = "accepted" | "updated" | "unaccepted"

export function termsStanding(
  records: readonly TermsAcceptance[],
  row: TermsRow | undefined,
): TermsStanding {
  const words = row?.words
  const saved = words && records.find((r) => r.vault === row.id && r.terms === termsKey(words))
  if (!saved) return "unaccepted"
  return words.version === undefined || acceptedDate(saved) >= words.version
    ? "accepted"
    : "updated"
}

/** Whether the account accepted the terms `row` names now, from the loaded acceptances. */
export const termsAccepted = (
  records: readonly TermsAcceptance[],
  row: TermsRow | undefined,
): boolean => termsStanding(records, row) === "accepted"

/** The next acceptance; undefined when the saved one already covers it. */
export const termsAcceptanceTransition = (
  current: TermsAcceptance | undefined,
  next: TermsAcceptance,
): TermsAcceptance | undefined =>
  current?.terms === next.terms &&
  (next.version === undefined || acceptedDate(current) >= next.version)
    ? undefined
    : next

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
      const next: TermsAcceptance = {
        vault: id,
        terms: termsKey(words),
        ...(words.version !== undefined && { version: words.version }),
      }
      await store.apply(id, (current) => termsAcceptanceTransition(current, next))
    },
  }
}
