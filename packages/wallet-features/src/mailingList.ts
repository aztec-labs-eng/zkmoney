export type MailingListPlacement = "investments"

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
