import { StyleSheet, View } from "react-native"
import { Disc, ListRow, Sheet, SheetHead, size, space } from "@obsidion/mobile-ds"
import { copy } from "./SendSheet.copy"

interface Props {
  /** Sends to the user's own Ethereum wallet: a withdrawal. */
  onYourself(): void
  /** Opens Send's search and paylink. */
  onSomeoneElse(): void
  onClose(): void
}

/** Send's first ask: to the user's own wallet, or to someone else. */
export function SendSheet({ onYourself, onSomeoneElse, onClose }: Props) {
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
