import type { ActivityEntry, ActivityItem } from "@obsidion/mobile-engine/protocol"
import { Platform, Share, View } from "react-native"
import { ActivityRow, opacity, type ActivityRowAction } from "@obsidion/mobile-ds"
import { figure, rowView } from "../../logic/activity/activity"
import { isDemoLink } from "../../logic/demo/demoState"
import { fill } from "../../logic/fill/fill"
import { shareContent } from "../../logic/links/shareContent"
import { copy } from "./ActivityItemRow.copy"

/** Opens the phone's share sheet on a paylink the account made, saying so when the demo made it. */
export async function sharePaylink(url: string, amount: string) {
  const text = isDemoLink(url) ? copy.demo.shareText : copy.shareText
  try {
    await Share.share(shareContent(fill(text, { amount }), url, Platform.OS))
  } catch {
    // The sheet could not open: the link's detail sheet can still copy it.
  }
}

/** Share, while someone can still claim the paylink `item` made. */
export function shareAction(item: ActivityItem): ActivityRowAction[] {
  const url = item.kind === "paylink" ? item.url : undefined
  if (!url) return []
  const onPress = () => void sharePaylink(url, figure(item))
  return [{ title: copy.share, tone: "gradient", onPress }]
}

/** An activity item's row in a feed's card. `dated` where no label over the card says its day. */
export function ActivityItemRow({
  item,
  now,
  dated,
  actions = shareAction(item),
  onOpen,
}: {
  item: ActivityEntry
  now: number
  dated: boolean
  /** The buttons under the row: Share alone, unless the page offers others. */
  actions?: readonly ActivityRowAction[]
  onOpen(item: ActivityItem): void
}) {
  // A split whose cancel is publishing dims and takes no press, as the web's leaving row.
  const going = item.kind === "split" && item.going !== undefined
  return (
    <View style={going && { opacity: opacity.off }}>
      <ActivityRow
        {...rowView(item, item.row, now, dated)}
        actions={actions}
        onPress={going ? undefined : () => onOpen(item)}
      />
    </View>
  )
}
