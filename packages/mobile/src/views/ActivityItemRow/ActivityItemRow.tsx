import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import { Share } from "react-native"
import { ActivityRow } from "@obsidion/mobile-ds"
import { figure, rowView } from "../../logic/activity/activity"
import { fill } from "../../logic/fill/fill"
import { rowTime } from "../../logic/time/time"
import { copy } from "./ActivityItemRow.copy"

/** Opens the phone's share sheet on a paylink the account made. */
export async function sharePaylink(url: string, amount: string) {
  try {
    await Share.share({ message: fill(copy.shareText, { amount }), url })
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
  const { counterparty, amount, status, mark } = rowView(item)
  return (
    <ActivityRow
      counterparty={counterparty}
      amount={amount}
      status={status}
      mark={mark}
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
