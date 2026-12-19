import { Notice, type NoticeProps } from "@obsidion/mobile-ds"
import { failureWords } from "../../logic/failure/failure"
import type { Reports } from "../../logic/report/report"
import { elapsed } from "../../logic/time/time"
import type { WalletNotice } from "../../logic/walletFirst/walletFirst"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy } from "./WayInNotice.copy"

/**
 * The way in's notice on Accounts and Wallet: one tile that changes in place from the boot to the
 * first balance. The welcome shows a boot in trouble with it too. A boot that failed offers Report.
 */
export function WayInNotice({ notice, reports }: { notice: WalletNotice; reports: Reports }) {
  const props = propsOf(notice)
  return (
    <Notice {...props}>
      {notice.kind === "retrying" && (
        <ReportAction failure={notice.failure} title={props.title} reports={reports} />
      )}
    </Notice>
  )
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
