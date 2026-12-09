import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View } from "react-native"
import { Button, Disc, size, space, Text } from "@obsidion/mobile-ds"
import { fill } from "../../logic/fill/fill"
import { rowTime } from "../../logic/time/time"
import { copy } from "./RequestReceived.copy"

/** A paid request link: what came in, with its note and time. */
export function RequestReceived({
  paid,
  onBack,
  onNewLink,
}: {
  paid: ActivityItem
  onBack(): void
  onNewLink(): void
}) {
  return (
    <>
      <View style={styles.received}>
        <Disc icon="check" size={size.resultMark} />
        <Text variant="title" align="center">
          {fill(copy.received, { amount: paid.amount.replace(/^\+/, "") })}
        </Text>
        <Text tone="secondary" align="center">
          {[paid.note, rowTime(paid.ts, Date.now())].filter(Boolean).join(" · ")}
        </Text>
      </View>
      <View style={styles.buttons}>
        <View style={styles.half}>
          <Button buttonStyle="secondary" title={copy.toWallet} onPress={onBack} />
        </View>
        <View style={styles.half}>
          <Button title={copy.newLink} onPress={onNewLink} />
        </View>
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  received: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: space[12] },
  buttons: { flexDirection: "row", gap: space[16] },
  half: { flex: 1 },
})
