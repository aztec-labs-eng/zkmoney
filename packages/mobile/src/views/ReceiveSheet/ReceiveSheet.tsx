import { StyleSheet, View } from "react-native"
import { Disc, ListRow, Sheet, SheetHead, size, space } from "@obsidion/mobile-ds"
import { copy } from "./ReceiveSheet.copy"

interface Props {
  /** Adds funds from the user's own wallet, through a deposit address. */
  onYourself(): void
  /** Opens the Receive page's link and code. */
  onSomeoneElse(): void
  onClose(): void
}

/** Receive's first ask: funds from the user's own wallet, or from someone else. */
export function ReceiveSheet({ onYourself, onSomeoneElse, onClose }: Props) {
  return (
    <Sheet onClose={onClose}>
      <SheetHead title={copy.title} onClose={onClose} />
      <View style={styles.rows}>
        <ListRow
          leading={<Disc icon="person" shape="tile" size={size.optionMark} />}
          title={copy.yourself.title}
          subtitle={copy.yourself.line}
          onPress={onYourself}
        />
        <ListRow
          leading={<Disc icon="users" shape="tile" size={size.optionMark} />}
          title={copy.someoneElse.title}
          subtitle={copy.someoneElse.line}
          onPress={onSomeoneElse}
        />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({ rows: { gap: space[8] } })
