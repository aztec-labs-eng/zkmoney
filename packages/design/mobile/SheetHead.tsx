import { useContext, useMemo, type ReactNode } from "react"
import { Animated, Pressable, StyleSheet, View } from "react-native"
import { pressable } from "./pressable"
import { RoundButton } from "./RoundButton"
import { copy } from "./SheetHead.copy"
import { SheetScroll } from "./sheetScroll"
import { Text } from "./Text"
import { usePalette } from "./theme"
import { layer, size, space } from "./tokens"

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

/**
 * A sheet's head: back and close on a row of their own, then a mark, the title and the line under it.
 * In a `Sheet`, the row follows the sheet's scroll on a strip of the sheet's color that reaches up to
 * its top, so back and close stay there while the rest scrolls under them out of sight, as when the
 * keyboard scrolls the sheet to its end.
 */
export function SheetHead({ title, subtitle, mark, markAction, onBack, onClose }: SheetHeadProps) {
  const { color } = usePalette()
  const scrolled = useContext(SheetScroll)
  const pinned = useMemo(
    () =>
      scrolled && [
        styles.pinned,
        {
          backgroundColor: color.sheet,
          transform: [
            {
              translateY: scrolled.interpolate({
                inputRange: [0, 1],
                outputRange: [0, 1],
                extrapolateLeft: "clamp",
              }),
            },
          ],
        },
      ],
    [scrolled, color.sheet],
  )
  return (
    <View style={styles.head}>
      {(onBack || onClose) && (
        <Animated.View style={[styles.corners, pinned]}>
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
        </Animated.View>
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
        <Text variant="title" align="center" accessibilityRole="header">
          {title}
        </Text>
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
  head: { gap: space[24], zIndex: layer.raised },
  corners: { flexDirection: "row", justifyContent: "space-between", zIndex: layer.raised },
  pinned: { marginTop: -space[24], paddingTop: space[24] },
  words: { alignItems: "center", gap: space[4] },
  mark: { marginBottom: space[12] },
})
