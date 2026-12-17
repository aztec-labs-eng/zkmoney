import { useState } from "react"
import { ScrollView, StyleSheet, View } from "react-native"
import { ChainIcon } from "./CoinIcon"
import { GroupLabel } from "./GroupLabel"
import { ListRow } from "./ListRow"
import { Text } from "./Text"
import { TextButton } from "./TextButton"
import { radius, size, space } from "./tokens"
import { usePalette } from "./theme"

/** A network the picker offers: its key, its name, and a line under the name in the list. */
export interface NetworkOption {
  key: string
  name: string
  line?: string
  /** The chain whose logo shows, when the name is not one, such as a test network's. */
  chain?: string
}

export interface NetworkPickerProps {
  /** Over the row, such as Network. */
  label: string
  /** The button that opens the list, such as Change. */
  change: string
  /** Every network, the current one included. With one, the row has no button. */
  options: readonly NetworkOption[]
  current: string
  onPick(key: string): void
}

/** The network something happens on: a row with its logo and name, and a list of the others. */
export function NetworkPicker({ label, change, options, current, onPick }: NetworkPickerProps) {
  const { color } = usePalette()
  // Open for one network, so the screen changing it closes the list too.
  const [openFor, setOpenFor] = useState<string>()
  const open = openFor === current
  const shown = options.find((o) => o.key === current) ?? options[0]
  const others = options.filter((o) => o !== shown)
  return (
    <View style={styles.group}>
      <GroupLabel>{label}</GroupLabel>
      {shown && (
        // No label: one would make the row a single element, and VoiceOver could not reach Change.
        <ListRow leading={<ChainIcon chain={shown.chain ?? shown.name} size={size.rowMark} />}>
          <Text variant="label" style={styles.grow}>
            {shown.name}
          </Text>
          {others.length > 0 && (
            <TextButton
              label={change}
              icon={open ? "chevron-up" : "chevron-down"}
              expanded={open}
              onPress={() => setOpenFor(open ? undefined : current)}
            />
          )}
        </ListRow>
      )}
      {open && (
        <ScrollView style={[styles.list, { backgroundColor: color.tile }]} nestedScrollEnabled>
          {others.map((o) => (
            <ListRow
              key={o.key}
              size="large"
              leading={<ChainIcon chain={o.chain ?? o.name} size={32} />}
              title={o.name}
              subtitle={o.line}
              onPress={() => {
                setOpenFor(undefined)
                onPick(o.key)
              }}
            />
          ))}
        </ScrollView>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  group: { gap: space[8] },
  grow: { flex: 1 },
  // A cut-off last row shows the list scrolls.
  list: { maxHeight: size.row * 3.5, borderRadius: radius[16], paddingHorizontal: space[8] },
})
