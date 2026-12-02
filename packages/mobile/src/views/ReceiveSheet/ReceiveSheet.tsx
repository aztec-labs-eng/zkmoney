import { StyleSheet, View } from "react-native"
import { Disc, ListRow, SheetHead, size, space } from "@obsidion/mobile-ds"
import { copy } from "./ReceiveSheet.copy"

interface Props {
  /** Adds funds from the user's own wallet, through a deposit address. */
  onYourself(): void
  /** Opens the Receive page's link and code. */
  onSomeoneElse(): void
  onClose(): void
}

/** Receive's first ask, in the receive sheet: funds from the user's own wallet, or from someone else. */
export function ReceiveSheet({ onYourself, onSomeoneElse, onClose }: Props) {
  return (
    <>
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
    </>
  )
}

const styles = StyleSheet.create({ rows: { gap: space[8] } })
