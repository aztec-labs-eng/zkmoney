import type {
  ActivityEntry,
  ActivityItem,
  ActivityRowWords,
} from "@obsidion/mobile-engine/protocol"
import { figure } from "../activity/activity.ts"
import { grouped } from "../amount/amount.ts"
import { shortAddress } from "../withdraw/withdraw.ts"
import { copy } from "./demo.copy.ts"

/** `item` with the row the page would word for it and the page that lists it, of the kinds the demo makes. */
export const withRow = (item: ActivityItem): ActivityEntry => {
  const listedOn = openOn(item)
  return { ...item, row: rowOf(item), filed: filedAs(item), ...(listedOn && { listedOn }) }
}

/** What the filters read of `item`, of the kinds the demo makes. */
function filedAs(item: ActivityItem): ActivityEntry["filed"] {
  const failed = "state" in item && item.state === "failed"
  const status = failed ? "failed" : item.pending ? "inProgress" : "completed"
  if (item.kind === "request" && !item.paid) return { status }
  if (item.kind === "withdrawal") return { type: "withdrawals", status }
  return { type: item.direction === "out" ? "sent" : "received", status }
}

/** The page that lists `item` until it settles. */
function openOn(item: ActivityItem): ActivityEntry["listedOn"] {
  if (item.kind === "request" && !item.paid) return "requests"
  return item.kind === "paylink" && item.created && item.url ? "paylinks" : undefined
}

function rowOf(item: ActivityItem): ActivityRowWords {
  const { title, direction } = item
  const amount = grouped(item.amount)
  const row: ActivityRowWords = {
    title,
    lead: "",
    timed: true,
    amount,
    tone: direction,
    icon: direction === "in" ? "arrow-down-left" : "arrow-up-right",
  }
  const words = copy.row
  switch (item.kind) {
    case "transfer":
      if (item.state === "failed") {
        const badge = { state: "failed", label: words.failed } as const
        return { ...row, lead: words.failed, tone: "failed", badge }
      }
      if (item.state === "pending") {
        const badge = { state: "progress", label: words.inProgress } as const
        const lead = direction === "in" ? words.receiving : words.sending
        return { ...row, lead, timed: false, tone: "muted", badge }
      }
      return row
    case "paylink": {
      const link = { ...row, title: words.paylink, lead: item.label ?? "", icon: "link" as const }
      return openOn(item)
        ? { ...link, title: item.note || link.title, amount: grouped(figure(item)) }
        : link
    }
    case "request":
      return {
        ...row,
        amount: grouped(figure(item)),
        tone: "out",
        ...(item.link
          ? { title: item.note || title, lead: item.label ?? "", icon: "link" as const }
          : { lead: item.note || words.youAsked, person: title }),
      }
    case "withdrawal": {
      const address = shortAddress(item.address)
      return {
        ...row,
        title: item.network ?? (title === address ? words.ethereum : title),
        lead: address,
        icon: "arrow-line-right",
      }
    }
    default:
      return row
  }
}
