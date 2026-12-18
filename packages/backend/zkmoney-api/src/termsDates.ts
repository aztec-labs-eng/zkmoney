/**
 * The date at the top of each provider's terms page the wallet links: Across's terms and privacy
 * policy, and the terms of each Savings vault's provider. A provider changes that date when it
 * changes its terms, so the wallet asks an account to accept them again once a page's date passes
 * the one it accepted.
 */

/**
 * Every terms page the wallet links that carries its own date. Morpho's Risks page has none, so
 * it is left out. A test checks that every vault's terms in `targets/` are listed.
 */
export const TERMS_PAGES = [
  "https://across.to/terms-of-service",
  "https://across.to/privacy-policy",
  "https://docs.sky.money/legal/skybase-international/terms-of-use",
  "https://docs.sky.money/legal/skybase-international/user-risks",
  "https://morpho.org/terms-of-use",
] as const

/** How long a read of the pages holds before a request reads them again. */
export const TERMS_READ_MAX_AGE_MS = 60 * 60_000

/** How long a read that left a page without a date holds. */
export const TERMS_READ_RETRY_MS = 5 * 60_000

/** How long one page may take to answer. */
const PAGE_TIMEOUT_MS = 10_000

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
]

/**
 * A date line such as "Dated: October 21, 2026", "Last Modified: 1 September 2026" or "Version
 * dated September 11, 2026". "Last updated 3 months ago" has no date, so it never matches.
 */
const DATE_LINE =
  /\b(?:dated|last modified|last updated|effective date)\s*:?\s*(?:(\d{1,2})\s+([a-z]+)|([a-z]+)\s+(\d{1,2}),?)\s+(\d{4})\b/gi

const ENTITIES: Record<string, string> = { "&nbsp;": " ", "&#160;": " ", "&amp;": "&" }

/** The page's words, without its scripts, styles and markup. */
function pageText(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;|&amp;/g, (entity) => ENTITIES[entity])
    .replace(/\s+/g, " ")
}

/** The first date line in a terms page, as YYYY-MM-DD; undefined when it has none. */
export function termsPageDate(html: string): string | undefined {
  for (const [, dayFirst, monthAfter, monthFirst, dayAfter, year] of pageText(html).matchAll(
    DATE_LINE,
  )) {
    const month = MONTHS.indexOf((monthAfter ?? monthFirst).toLowerCase())
    const day = Number(dayFirst ?? dayAfter)
    if (month < 0) continue
    const date = new Date(Date.UTC(Number(year), month, day))
    if (date.getUTCMonth() !== month || date.getUTCDate() !== day) continue
    return date.toISOString().slice(0, 10)
  }
  return undefined
}

/** Each page's date by its URL. A page whose date was never read is absent. */
export type TermsDates = Record<string, string>

export interface TermsDatesReader {
  /**
   * The dates the last read found. The first call waits for a read; later calls answer at once,
   * and start a new read once the last is `maxAgeMs` old, or `retryMs` while a page has no date.
   */
  current(): Promise<TermsDates>
}

export function createTermsDatesReader({
  pages = TERMS_PAGES,
  fetchImpl = (...args) => fetch(...args),
  now = Date.now,
  maxAgeMs = TERMS_READ_MAX_AGE_MS,
  retryMs = TERMS_READ_RETRY_MS,
}: {
  pages?: readonly string[]
  fetchImpl?: typeof fetch
  now?: () => number
  maxAgeMs?: number
  retryMs?: number
} = {}): TermsDatesReader {
  const dates: TermsDates = {}
  let readAt: number | undefined
  let reading: Promise<void> | undefined

  // A page that fails keeps the date it last had, so a provider's outage never asks again.
  const readPage = async (url: string) => {
    try {
      const response = await fetchImpl(url, {
        headers: { accept: "text/html" },
        signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
      })
      if (!response.ok) throw new Error(`status ${response.status}`)
      const date = termsPageDate(await response.text())
      if (!date) throw new Error("no date line")
      dates[url] = date
    } catch (e) {
      console.warn(`[terms] could not read the date of ${url}: ${(e as Error).message}`)
    }
  }

  const read = () =>
    (reading ??= Promise.all(pages.map(readPage)).then(() => {
      readAt = now()
      reading = undefined
    }))

  return {
    async current() {
      const holds = pages.every((url) => Object.hasOwn(dates, url)) ? maxAgeMs : retryMs
      if (readAt === undefined) await read()
      else if (now() - readAt >= holds) void read()
      return { ...dates }
    },
  }
}
