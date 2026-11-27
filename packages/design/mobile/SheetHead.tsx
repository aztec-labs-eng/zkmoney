import type { ReactNode } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import { pressable } from "./pressable"
import { RoundButton } from "./RoundButton"
import { copy } from "./SheetHead.copy"
import { Text } from "./Text"
import { size, space } from "./tokens"

export interface SheetHeadProps {
  title: string
  subtitle?: string
  /** Above the title: a disc, an illustration. */
  mark?: ReactNode
  /** Makes the mark a button; VoiceOver reads its label, since the mark shows no text. */
  markAction?: { label: string; onPress(): void }
  /** Beside the title, which then sits at the start of its row. */
  action?: ReactNode
  onBack?(): void
  onClose?(): void
}

/** A sheet's head: back and close on a row of their own, then a mark, the title and the line under it. */
export function SheetHead({
  title,
  subtitle,
  mark,
  markAction,
  action,
  onBack,
  onClose,
}: SheetHeadProps) {
  return (
    <View style={styles.head}>
      {(onBack || onClose) && (
        <View style={styles.corners}>
          {onBack ? (
            <RoundButton
              icon="chevron-left"
              iconSize={18}
              size={size.sheetButton}
              label={copy.back}
              onPress={onBack}
            />
          ) : (
            <View />
          )}
          {onClose && (
            <RoundButton
              icon="close"
              iconSize={18}
              size={size.sheetButton}
              label={copy.close}
              onPress={onClose}
            />
          )}
        </View>
      )}
      <View style={styles.words}>
        {markAction ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={markAction.label}
            onPress={markAction.onPress}
            style={({ pressed }) => [styles.mark, pressed && pressable.pressed]}
          >
            {mark}
          </Pressable>
        ) : (
          mark && <View style={styles.mark}>{mark}</View>
        )}
        {action ? (
          <View style={styles.titleRow}>
            <Text variant="title" accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            {action}
          </View>
        ) : (
          <Text variant="title" align="center" accessibilityRole="header">
            {title}
          </Text>
        )}
        {subtitle && (
          <Text tone="secondary" align="center">
            {subtitle}
          </Text>
        )}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  head: { gap: space[24] },
  corners: { flexDirection: "row", justifyContent: "space-between" },
  words: { alignItems: "center", gap: space[4] },
  mark: { marginBottom: space[12] },
  titleRow: { alignSelf: "stretch", flexDirection: "row", alignItems: "center", gap: space[12] },
  // The title keeps its width; the action beside it gives way.
  title: { flexGrow: 1, flexShrink: 0 },
})
