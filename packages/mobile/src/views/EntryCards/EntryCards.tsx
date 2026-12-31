import type { EngineActivity } from "@obsidion/mobile-engine/protocol"
import copy from "@obsidion/wallet-features/activity/EntryTiles/EntryTiles.copy"
import { StyleSheet, View } from "react-native"
import { EntryCard, space } from "@obsidion/mobile-ds"
import { openItems } from "../../logic/activity/activity"
import { fill } from "../../logic/fill/fill"
import { RequestsUnavailable } from "../RequestsUnavailable/RequestsUnavailable"

/**
 * The ways in to Requests and Paylinks, over Activity's rows and under Wallet's, as the web's. Each
 * counts what waits there: the requests contacts sent the account, and its unclaimed paylinks.
 */
export function EntryCards({
  activity,
  onOpen,
}: {
  activity?: EngineActivity
  onOpen(list: "openRequests" | "openPaylinks"): void
}) {
  const requests = activity?.received?.length ?? 0
  const paylinks = openItems(activity, "paylinks").length
  return (
    <View style={styles.cards}>
      <EntryCard
        icon="arrows-down-up"
        {...copy.requests}
        count={requests}
        countLabel={fill(copy.requestsCount, { count: String(requests) })}
        onPress={() => onOpen("openRequests")}
      />
      <EntryCard
        icon="link"
        {...copy.paylinks}
        count={paylinks}
        countLabel={fill(copy.paylinksCount, { count: String(paylinks) })}
        onPress={() => onOpen("openPaylinks")}
      />
      {activity?.requestsUnavailable && <RequestsUnavailable />}
    </View>
  )
}

const styles = StyleSheet.create({ cards: { gap: space[12] } })
