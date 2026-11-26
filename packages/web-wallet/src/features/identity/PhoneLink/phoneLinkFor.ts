import { peekClaimStash } from "@obsidion/front-core"
import { hasConnectStash } from "@obsidion/wallet-features/connectStash"
import type { Landing } from "../../../lib/trafficSource"
import type { tabStash } from "../../../platform/storage/tabStash"

/** The address the phone opens, and what it carries that the panel names. */
export type PhoneLinkTarget = { url: string; keeps?: "invite" | "paylink" }

/**
 * Where "Your phone" sends a sign-up this computer can't hand to a phone itself: the paylink this
 * tab holds, which the phone then claims or signs up with, else the home page with the invite this
 * visit landed with. None where the tab holds what an address can't carry: a contact's connect
 * request, or a free tag's grant, both kept in this browser alone.
 */
export function phoneLinkFor(input: {
  tab: typeof tabStash
  landing: Pick<Landing, "withSource">
  invite?: string
  grant: boolean
}): PhoneLinkTarget | undefined {
  if (input.grant || hasConnectStash(input.tab)) return undefined
  const { origin } = window.location
  const { landing, invite } = input
  const paylink = peekClaimStash(input.tab)
  if (paylink) return { url: landing.withSource(`${origin}/link#${paylink}`), keeps: "paylink" }
  if (!invite) return { url: landing.withSource(`${origin}/`) }
  return {
    url: landing.withSource(`${origin}/?${new URLSearchParams({ invite })}`),
    keeps: "invite",
  }
}
