import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import { Share } from "react-native"
import { ActivityRow } from "@obsidion/mobile-ds"
import { figure, rowView } from "../../logic/activity/activity"
import { isDemoLink } from "../../logic/demo/demoState"
import { fill } from "../../logic/fill/fill"
import { rowTime } from "../../logic/time/time"
import { copy } from "./ActivityItemRow.copy"

/** Opens the phone's share sheet on a paylink the account made, saying so when the demo made it. */
export async function sharePaylink(url: string, amount: string) {
  const text = isDemoLink(url) ? copy.demo.shareText : copy.shareText
  try {
    await Share.share({ message: fill(text, { amount }), url })
  } catch {
    // The sheet could not open: the link's detail sheet can still copy it.
  }
}

/** An activity item's row in a feed. */
export function ActivityItemRow({
  item,
  now,
  onOpen,
}: {
  item: ActivityItem
  now: number
  onOpen(item: ActivityItem): void
}) {
  const url = item.kind === "paylink" ? item.url : undefined
  const { counterparty, amount, status, mark, struck } = rowView(item)
  return (
    <ActivityRow
      counterparty={counterparty}
      amount={amount}
      status={status}
      mark={mark}
      struck={struck}
      timestamp={rowTime(item.ts, now)}
      actions={
        url
          ? [
              {
                title: copy.share,
                tone: "gradient",
                onPress: () => void sharePaylink(url, figure(item)),
              },
            ]
          : undefined
      }
      onPress={() => onOpen(item)}
    />
  )
}
