import { UNREAD } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { fmt } from "../../lib/fmt"
import { useSession } from "../../session/session"
import { shortAddr } from "../../ui/format"
import copy from "./pots.copy"

/**
 * How a pot names an account: "You", its tag once the Registry says the tag is that account's, or
 * its short address. A tag is the account's own claim in its `Joined` event, so it shows only once
 * it checks out.
 */
export function usePotName(account: string, me: string | undefined, tag?: string): string {
  const session = useSession()
  const verified = useStore(tag ? session.page.chain.tagResolution(tag) : UNREAD, (read) =>
    read.status === "ready" && read.value.status === "resolved"
      ? read.value.l2Address.toLowerCase() === account.toLowerCase()
      : false,
  )
  if (me && account.toLowerCase() === me.toLowerCase()) return copy.you
  return tag && verified ? fmt(copy.tag, { tag }) : shortAddr(account)
}
