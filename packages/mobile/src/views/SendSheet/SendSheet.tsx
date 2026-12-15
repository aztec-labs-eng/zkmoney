import { StyleSheet, View } from "react-native"
import { Disc, ListRow, Sheet, SheetHead, size, space } from "@obsidion/mobile-ds"
import { copy } from "./SendSheet.copy"

interface Props {
  /** Opens Send's @tag search. */
  onUser(): void
  /** Opens a paylink's amount. */
  onPaylink(): void
  /** Opens the wallet address a withdrawal pays. */
  onAddress(): void
  onClose(): void
}

/** Send's three ways: to a zk.money user, as a paylink, or to a wallet address. */
export function SendSheet({ onUser, onPaylink, onAddress, onClose }: Props) {
  return (
    <Sheet onClose={onClose}>
      <SheetHead title={copy.title} />
      <View style={styles.rows}>
        <ListRow
          leading={<Disc icon="at" shape="tile" size={size.optionMark} />}
          title={copy.user.title}
          subtitle={copy.user.line}
          onPress={onUser}
        />
        <ListRow
          leading={<Disc icon="link" shape="tile" size={size.optionMark} />}
          title={copy.paylink.title}
          subtitle={copy.paylink.line}
          onPress={onPaylink}
        />
        <ListRow
          leading={<Disc icon="wallet" shape="tile" size={size.optionMark} />}
          title={copy.address.title}
          subtitle={copy.address.line}
          onPress={onAddress}
        />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({ rows: { gap: space[8] } })
