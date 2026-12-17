import { mailingListLink } from "@obsidion/wallet-features/mailingList"

/**
 * Investments' link to the mailing list, from the build's `VITE_MAILING_LIST_URL`. Unset, the More
 * coming soon card says what is coming and offers no way to join.
 */
export const investMailingListLink = mailingListLink(
  import.meta.env.VITE_MAILING_LIST_URL as string | undefined,
  "investments",
)
