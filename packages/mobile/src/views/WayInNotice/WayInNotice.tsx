import { Notice, type NoticeProps } from "@obsidion/mobile-ds"
import { elapsed } from "../../logic/time/time"
import type { WalletNotice } from "../../logic/walletFirst/walletFirst"
import { copy } from "./WayInNotice.copy"

/**
 * The way in's notice on Accounts and Wallet: one tile that changes in place from the boot to the
 * first balance. A boot in trouble blocks the app with a screen of its own instead.
 */
export function WayInNotice({ notice }: { notice: WalletNotice }) {
  return <Notice {...propsOf(notice)} />
}

function propsOf(notice: WalletNotice): NoticeProps {
  switch (notice.kind) {
    case "starting":
      return {
        icon: "info",
        busy: true,
        title: copy.starting,
        body: notice.confirmed ? copy.confirmed : copy.startingBody,
      }
    case "creating":
      return { icon: "info", busy: true, title: copy.creating, body: copy.confirmed }
    case "finding":
      return notice.slow
        ? {
            icon: "alert",
            tone: "warn",
            busy: true,
            title: copy.finding,
            aside: elapsed(notice.elapsedMs),
            body: copy.slow,
          }
        : { icon: "search-field", busy: true, title: copy.finding, body: copy.confirmed }
    case "clearing":
      return {
        icon: "info",
        busy: true,
        title: copy.clearing,
        ...(!notice.kept && { body: copy.confirmed }),
      }
    case "opening":
      return {
        icon: "info",
        busy: true,
        title: copy.opening,
        ...(!notice.kept && { body: copy.confirmed }),
      }
    case "syncing":
      return {
        icon: "hourglass",
        busy: true,
        title: copy.syncing,
        ...(notice.elapsedMs !== undefined && {
          aside: elapsed(notice.elapsedMs),
          body: copy.longSync,
        }),
      }
  }
}
