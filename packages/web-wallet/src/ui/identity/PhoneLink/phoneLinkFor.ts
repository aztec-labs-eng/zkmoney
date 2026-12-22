import { peekClaimStash } from "@obsidion/front-core"
import { hasConnectStash } from "@obsidion/wallet-features/connectStash"
import type { Landing } from "../../../lib/trafficSource"
import type { tabStash } from "../../../platform/storage/tabStash"

export type PhoneLinkTarget = { url: string; keeps?: "invite" | "paylink" }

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
