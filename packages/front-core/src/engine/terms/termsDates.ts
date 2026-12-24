import { WalletError } from "../errors"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import { within } from "../runtime/runtime"

/**
 * The date at the top of each provider terms page zkmoney-api reads, by the page's URL, as
 * YYYY-MM-DD. A page it could not read is absent.
 */
export type TermsDates = Readonly<Record<string, string>>

export type TermsDatesRead = (signal: AbortSignal) => Promise<TermsDates>

/** How long a read holds. zkmoney-api reads the pages at most hourly. */
const TERMS_DATES_STALE_MS = 60 * 60_000

/** How long zkmoney-api may take to answer, so a move that waits on the dates never hangs. */
const TERMS_DATES_TIMEOUT_MS = 8_000

/** How soon a failed read is tried again while a review shows. */
const TERMS_DATES_RETRY = { baseMs: 5_000, maxMs: 5 * 60_000 }

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

const unavailable = (detail: string, cause?: unknown) =>
  new WalletError("terms.unavailable", detail, { cause })

/**
 * zkmoney-api's `GET /v1/terms` at `url`. Without a URL there are no dates, and every review asks
 * by the dates the build knows. An entry that is not a date is dropped.
 */
export function zkmoneyTermsDates(
  url: string | undefined,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): TermsDatesRead {
  return async (signal) => {
    if (!url) return {}
    const response = await fetchImpl(url, { signal }).catch((e: unknown) => {
      throw unavailable("no answer", e)
    })
    if (!response.ok) throw unavailable(`status ${response.status}`)
    const body = (await response.json().catch((e: unknown) => {
      throw unavailable("not JSON", e)
    })) as { pages?: unknown } | null
    const pages = body?.pages
    if (typeof pages !== "object" || pages === null) throw unavailable("no pages")
    return Object.fromEntries(
      Object.entries(pages).filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === "string" && ISO_DATE.test(entry[1]),
      ),
    )
  }
}

/** The dates on the providers' terms pages, read when a review shows them. */
export function termsDates(query: QueryFactory, read: TermsDatesRead): QueryEntry<TermsDates> {
  return query<[], TermsDates>("termsDates", {
    load: (signal) => within(read(signal), "termsDates", { ms: TERMS_DATES_TIMEOUT_MS, signal }),
    stale: TERMS_DATES_STALE_MS,
    retry: TERMS_DATES_RETRY,
  })()
}
