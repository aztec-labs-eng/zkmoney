import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import { Platform, Share, View } from "react-native"
import { ActivityRow, opacity } from "@obsidion/mobile-ds"
import splitCopy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { figure, rowView, rowWhen } from "../../logic/activity/activity"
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
  const split = item.kind === "split" ? item : undefined
  const when = rowWhen(item, now)
  // A split whose cancel is publishing dims and takes no press, as the web's leaving row.
  const going = split?.going !== undefined
  return (
    <View style={going && { opacity: opacity.off }}>
      <ActivityRow
        counterparty={counterparty}
        amount={amount}
        status={status}
        mark={mark}
        struck={struck}
        // A split's row says how many paid before the time, as the web's `SplitRow`.
        timestamp={
          split?.count === undefined
            ? when
            : fill(splitCopy.paidCountAt, {
                paid: String(split.paidCount ?? 0),
                count: String(split.count),
                time: when,
              })
        }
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
