import { useState } from "react"
import { Modal, Pressable, StyleSheet, useWindowDimensions, View } from "react-native"
import {
  Icon,
  opacity,
  Qr,
  radius,
  space,
  Text,
  usePalette,
  type IconName,
} from "@obsidion/mobile-ds"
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
      <CodeAction
        icon="qr-code"
        label={copy.fullScreen}
        disabled={!value}
        onPress={() => setOpen(true)}
      />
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

/** Its reach past the words: 44 points tall over a caption line, and short of the next action. */
const REACH = { top: space[16], bottom: space[16], left: space[8], right: space[8] }

/** A small action under a code, such as Full screen, or Share beside it. */
export function CodeAction({
  icon,
  label,
  disabled,
  onPress,
}: {
  icon: IconName
  label: string
  disabled?: boolean
  onPress(): void
}) {
  const { color } = usePalette()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      hitSlop={REACH}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.pressed, disabled && styles.off]}
    >
      <Icon name={icon} size={16} color={color.textPrimary} />
      <Text variant="captionMed">{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  button: { flexDirection: "row", alignItems: "center", gap: space[6] },
  pressed: { opacity: opacity.pressed },
  off: { opacity: opacity.off },
  screen: { flex: 1, alignItems: "center", justifyContent: "center", gap: space[24] },
  tile: { padding: space[16], borderRadius: radius[16] },
})
