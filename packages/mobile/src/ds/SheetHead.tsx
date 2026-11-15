import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { RoundButton } from "./RoundButton"
import { copy } from "./SheetHead.copy"
import { Text } from "./Text"
import { layer, space } from "./tokens"

export interface SheetHeadProps {
  title: string
  subtitle?: string
  /** Above the title: a disc, an illustration. */
  mark?: ReactNode
  onBack?(): void
  onClose?(): void
}

/** A sheet's head: back and close in its corners, a mark, a title and the line under it. */
export function SheetHead({ title, subtitle, mark, onBack, onClose }: SheetHeadProps) {
  return (
    <View style={styles.head}>
      <View style={styles.corners}>
        {onBack ? <RoundButton icon="chevron-left" label={copy.back} onPress={onBack} /> : <View />}
        {onClose && <RoundButton icon="close" label={copy.close} onPress={onClose} />}
      </View>
      {mark}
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
