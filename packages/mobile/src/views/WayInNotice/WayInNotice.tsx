import { Notice, type NoticeProps } from "@obsidion/mobile-ds"
import { formatClaimCountdown } from "@obsidion/wallet-features/paylink/claimWindow"
import { failureWords } from "../../logic/failure/failure"
import type { WalletNotice } from "../../logic/walletFirst/walletFirst"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { copy } from "./WayInNotice.copy"

/** Wallet's notice on the way in: one tile that changes in place from the boot to the first balance. */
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
    case "offline":
      return { icon: "alert", tone: "warn", title: copy.offline, body: copy.offlineBody }
    case "retrying":
      return {
        icon: "alert",
        tone: "warn",
        title: failureWords(notice.failure, failureCopy),
        body: copy.retrying,
      }
    case "passkey":
      return {
        icon: "key",
        busy: true,
        title: copy.passkey,
        ...(notice.starting && { body: copy.passkeyStarting }),
      }
    case "finding":
      return notice.slow
        ? {
            icon: "alert",
            tone: "warn",
            busy: true,
            title: copy.finding,
            aside: formatClaimCountdown(notice.elapsedMs / 1000),
            body: copy.slow,
          }
        : { icon: "search-field", busy: true, title: copy.finding, body: copy.confirmed }
    case "clearing":
      return { icon: "info", busy: true, title: copy.clearing, body: copy.confirmed }
    case "opening":
      return { icon: "info", busy: true, title: copy.opening, body: copy.confirmed }
    case "syncing":
      return {
        icon: "hourglass",
        busy: true,
        title: copy.syncing,
        ...(notice.elapsedMs !== undefined && {
          aside: formatClaimCountdown(notice.elapsedMs / 1000),
          body: copy.longSync,
        }),
      }
  }
}
