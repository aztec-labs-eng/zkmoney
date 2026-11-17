import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import { Share } from "react-native"
import { ActivityRow } from "@obsidion/mobile-ds"
import { figure, rowView, type ListedItem } from "../../logic/activity/activity"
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

/** An activity item's row, as the web wallet's feed draws it on a phone. */
export function ActivityItemRow({
  item,
  now,
  onOpen,
}: {
  item: ListedItem
  now: number
  onOpen(item: ActivityItem): void
}) {
  const url = item.kind === "paylink" ? item.url : undefined
  return (
    <ActivityRow
      {...rowView(item)}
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
