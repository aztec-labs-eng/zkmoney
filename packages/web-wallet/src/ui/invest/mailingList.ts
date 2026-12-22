import { mailingListLink } from "@obsidion/wallet-features/mailingList"

export const investMailingListLink = mailingListLink(
  import.meta.env.VITE_MAILING_LIST_URL as string | undefined,
  "investments",
)
