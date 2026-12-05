import {
  peekLinkSipa,
  UNREAD,
  type PageLinkSipa,
  type TabStash,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { linkSipaSplit, shownLinkSipa, type LinkSipaSplit } from "../../linkSipa/linkSipaStatus"

/** What the hook reads of the front's page: the tab's stashed link and each link's read. */
type LinkSipaPage = {
  linkSipa: PageLinkSipa
  platform: { storage: { tabStash: TabStash } }
}

/** What the link stashed on this tab pays a signup; undefined with no link or one that cannot pay. */
export function useLinkSipaSplit(
  { page }: { page: LinkSipaPage },
  enabled = true,
): LinkSipaSplit | undefined {
  const stashed = enabled ? peekLinkSipa(page.platform.storage.tabStash) : null
  const state = useStore(stashed ? page.linkSipa(stashed.fragment) : UNREAD)
  return linkSipaSplit(shownLinkSipa(state))
}
