import type { ActivityEntry, ActivityItem } from "@obsidion/mobile-engine/protocol"
import { Platform, Share, View } from "react-native"
import { ActivityRow, opacity } from "@obsidion/mobile-ds"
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

/** An activity item's row in a feed's card. `dated` where no label over the card says its day. */
export function ActivityItemRow({
  item,
  now,
  dated,
  onOpen,
}: {
  item: ActivityEntry
  now: number
  dated: boolean
  onOpen(item: ActivityItem): void
}) {
  const url = item.kind === "paylink" ? item.url : undefined
  // A split whose cancel is publishing dims and takes no press, as the web's leaving row.
  const going = item.kind === "split" && item.going !== undefined
  return (
    <View style={going && { opacity: opacity.off }}>
      <ActivityRow
        {...rowView(item, item.row, now, dated)}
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
        onPress={going ? undefined : () => onOpen(item)}
      />
    </View>
  )
}
