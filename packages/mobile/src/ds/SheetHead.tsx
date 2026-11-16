import type { ReactNode } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import { pressable } from "./pressable"
import { RoundButton } from "./RoundButton"
import { copy } from "./SheetHead.copy"
import { Text } from "./Text"
import { layer, space } from "./tokens"

export interface SheetHeadProps {
  title: string
  subtitle?: string
  /** Above the title: a disc, an illustration. */
  mark?: ReactNode
  /** Makes the mark a button; VoiceOver reads its label, since the mark shows no text. */
  markAction?: { label: string; onPress(): void }
  onBack?(): void
  onClose?(): void
}

/** A sheet's head: back and close in its corners, a mark, a title and the line under it. */
export function SheetHead({ title, subtitle, mark, markAction, onBack, onClose }: SheetHeadProps) {
  return (
    <View style={styles.head}>
      <View style={styles.corners} pointerEvents="box-none">
        {onBack ? <RoundButton icon="chevron-left" label={copy.back} onPress={onBack} /> : <View />}
        {onClose && <RoundButton icon="close" label={copy.close} onPress={onClose} />}
      </View>
      {markAction ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={markAction.label}
          onPress={markAction.onPress}
          style={({ pressed }) => pressed && pressable.pressed}
        >
          {mark}
        </Pressable>
      ) : (
        mark
      )}
      <Text variant="title" align="center" style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      {subtitle && (
        <Text variant="caption" tone="secondary" align="center">
          {subtitle}
        </Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  head: { alignItems: "center", gap: space[4] },
  corners: {
    position: "absolute",
    top: -12,
    left: -4,
    right: -6,
    flexDirection: "row",
    justifyContent: "space-between",
    zIndex: layer.raised,
  },
  title: { marginTop: space[16] },
})
