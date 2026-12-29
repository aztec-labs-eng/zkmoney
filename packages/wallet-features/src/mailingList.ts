/** Where in the wallet a link to the mailing list sits. Each is the `utm_campaign` it carries. */
export type MailingListPlacement = "investments"

/**
 * The mailing list's link for a placement: the list's https URL with the wallet's UTM tags, so the
 * list can tell which part of the wallet a sign-up came from. Undefined without an https URL, so a
 * missing or stray setting never becomes a link.
 */
export function mailingListLink(
  listUrl: string | undefined,
  placement: MailingListPlacement,
): string | undefined {
  let url: URL
  try {
    url = new URL(listUrl?.trim() ?? "")
  } catch {
    return undefined
  }
  if (url.protocol !== "https:") return undefined
  url.searchParams.set("utm_source", "wallet")
  url.searchParams.set("utm_medium", "app")
  url.searchParams.set("utm_campaign", placement)
  return url.toString()
}
