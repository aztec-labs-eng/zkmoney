/** Pages outside the wallet that a build links to, each read from the build environment. */

/** An https URL, else undefined, so a stray value never becomes a link. */
function httpsUrl(value: string | undefined): string | undefined {
  const url = value?.trim()
  if (!url || !URL.canParse(url)) return undefined
  return new URL(url).protocol === "https:" ? url : undefined
}

/**
 * The mailing list for news of what Investments adds next (`VITE_MAILING_LIST_URL`). Unset, the
 * More coming soon card says what is coming and offers no way to join.
 */
export const mailingListUrl = httpsUrl(import.meta.env.VITE_MAILING_LIST_URL as string | undefined)
