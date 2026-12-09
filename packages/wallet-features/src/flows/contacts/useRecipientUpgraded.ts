import { UNREAD } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { selectRecipientUpgraded } from "../../contacts/contactsView"
import type { TagResolutionPage } from "./contactPay"

/** Whether `tag` has upgraded, from the page's Registry read: `undefined` while it reads, and `true` without a tag. */
export function useRecipientUpgraded(
  session: TagResolutionPage,
  tag: string | undefined,
): boolean | undefined {
  const upgraded = useStore(
    tag ? session.page.chain.tagResolution(tag) : UNREAD,
    selectRecipientUpgraded,
  )
  return tag ? upgraded : true
}
