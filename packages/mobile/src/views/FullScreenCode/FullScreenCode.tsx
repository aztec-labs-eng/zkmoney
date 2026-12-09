import { useState } from "react"
import { Modal, Pressable, StyleSheet, useWindowDimensions, View } from "react-native"
import { Icon, opacity, Qr, radius, space, Text, usePalette } from "@obsidion/mobile-ds"
import { copy } from "./FullScreenCode.copy"

/**
 * Full screen, which shows the code as large as the phone allows, for a camera across a table.
 * A tap closes it. Without a value the button stays, disabled.
 */
export function FullScreenCode({ value, label }: { value?: string; label: string }) {
  const [open, setOpen] = useState(false)
  const { color } = usePalette()
  const { width, height } = useWindowDimensions()
  const side = Math.min(width, height) - 2 * space[32]
  const close = () => setOpen(false)
  return (
    <>
      <Pressable
        accessibilityRole="button"
        hitSlop={space[8]}
        disabled={!value}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <Icon name="qr-code" size={16} color={color.textPrimary} />
        <Text variant="captionMed">{copy.fullScreen}</Text>
      </Pressable>
      {value && (
        <Modal visible={open} animationType="fade" onRequestClose={close}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copy.close}
            onPress={close}
            style={[styles.screen, { backgroundColor: color.canvas }]}
          >
            <View style={[styles.tile, { backgroundColor: color.white }]}>
              <Qr value={value} size={side - 2 * space[16]} label={label} />
            </View>
            <Text tone="secondary">{copy.tapToClose}</Text>
          </Pressable>
        </Modal>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  button: { flexDirection: "row", alignItems: "center", gap: 6 },
  pressed: { opacity: opacity.pressed },
  screen: { flex: 1, alignItems: "center", justifyContent: "center", gap: space[24] },
  tile: { padding: space[16], borderRadius: radius[16] },
})
