import { StyleSheet, View } from "react-native"
import { Button, Disc, Sheet, SheetHead, size, space } from "@obsidion/mobile-ds"
import { fill } from "../../logic/fill/fill"
import { copy } from "./FirstDepositSheet.copy"

/**
 * Receive while the account has no money yet: its @tag takes payments only once the first deposit
 * registers it, so the sheet says so and offers Add money.
 */
export function FirstDepositSheet({
  tag,
  onAddMoney,
  onClose,
}: {
  tag: string
  onAddMoney(): void
  onClose(): void
}) {
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        mark={<Disc icon="arrow-down-left-bold" tone="control" size={size.sheetAvatar} />}
        title={copy.title}
        subtitle={fill(copy.line, { tag })}
        onClose={onClose}
      />
      <View style={styles.actions}>
        <Button title={copy.addMoney} onPress={onAddMoney} />
        <Button buttonStyle="secondary" title={copy.notNow} onPress={onClose} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  actions: { gap: space[12] },
})
