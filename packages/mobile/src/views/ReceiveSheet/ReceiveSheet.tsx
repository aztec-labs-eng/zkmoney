import { StyleSheet, View } from "react-native"
import { Disc, ListRow, Sheet, SheetHead, size, space } from "@obsidion/mobile-ds"
import splitCopy from "@obsidion/wallet-features/splits/SplitFormScreen/SplitFormScreen.copy"
import { copy } from "./ReceiveSheet.copy"

interface Props {
  /** Opens Request money, which asks one zk.money user for money by their @tag. */
  onAsk(): void
  /** Opens the request link and its QR code, which anyone can pay. */
  onRequestLink(): void
  /** Opens Split a bill, where the build splits bills. */
  onSplit?(): void
  /** Adds money from another wallet or an exchange, through a deposit address. */
  onAddMoney(): void
  onClose(): void
}

/**
 * Receive's ways in: request money from a zk.money user, share a request link, split a bill where
 * the build splits bills, or add money.
 */
export function ReceiveSheet({ onAsk, onRequestLink, onSplit, onAddMoney, onClose }: Props) {
  return (
    <Sheet onClose={onClose}>
      <SheetHead title={copy.title} />
      <View style={styles.rows}>
        <ListRow
          leading={<Disc icon="at" shape="tile" size={size.optionMark} />}
          title={copy.ask.title}
          subtitle={copy.ask.line}
          onPress={onAsk}
        />
        <ListRow
          leading={<Disc icon="qr-code" shape="tile" size={size.optionMark} />}
          title={copy.link.title}
          subtitle={copy.link.line}
          onPress={onRequestLink}
        />
        {onSplit && (
          <ListRow
            leading={<Disc icon="users" shape="tile" size={size.optionMark} />}
            title={splitCopy.title}
            subtitle={copy.split.line}
            onPress={onSplit}
          />
        )}
        <ListRow
          leading={<Disc icon="plus" shape="tile" size={size.optionMark} />}
          title={copy.addMoney.title}
          subtitle={copy.addMoney.line}
          onPress={onAddMoney}
        />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({ rows: { gap: space[8] } })
