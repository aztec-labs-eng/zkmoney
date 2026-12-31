import { useContext, useMemo, type ReactNode } from "react"
import { Animated, Pressable, StyleSheet, View } from "react-native"
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg"
import { liquidGlass } from "./Glass"
import { pressable } from "./pressable"
import { RoundButton } from "./RoundButton"
import { copy } from "./SheetHead.copy"
import { SHEET_TOP } from "./sheetHeight"
import { SheetScroll } from "./sheetScroll"
import { Text } from "./Text"
import { TextButton } from "./TextButton"
import { usePalette } from "./theme"
import { layer, radius, size, space } from "./tokens"
import { keepTagsWhole } from "./wholeTags"

export interface SheetHeadProps {
  title: string
  subtitle?: string
  /** Above the title: a disc, an illustration. */
  mark?: ReactNode
  /** Makes the mark a button; VoiceOver reads its label, since the mark shows no text. */
  markAction?: { label: string; onPress(): void }
  onBack?(): void
  /**
   * Floats a close button in the head's top corner, for a sheet with an input, which a stray swipe
   * would close with what was typed. It takes no room: the words keep clear of it.
   */
  onClose?(): void
  /** A text button in the head's top corner, in the close button's place, such as Reset. */
  action?: { label: string; onPress(): void }
}

/**
 * A sheet's head: back on a row of its own, then a mark, the title and the line under it, and close
 * floating in its top corner. In a `Sheet` that scrolls, back and close rise toward the sheet's top
 * and stay there, so they stay in view while the rest scrolls under them, as when the keyboard
 * scrolls the sheet toward its end. From iOS 26 back is Liquid Glass over what scrolls. Earlier iOS
 * and Android set it on a strip of the sheet's color that fades out below it with rounded corners.
 */
export function SheetHead({
  title,
  subtitle,
  mark,
  markAction,
  onBack,
  onClose,
  action,
}: SheetHeadProps) {
  const { color } = usePalette()
  const scroll = useContext(SheetScroll)
  const rise = useMemo(
    () =>
      scroll && {
        transform: [
          {
            translateY: scroll.interpolate({
              inputRange: [LIFT, LIFT + 1],
              outputRange: [0, 1],
              extrapolateLeft: "clamp",
            }),
          },
        ],
      },
    [scroll],
  )
  const pinned = useMemo(
    () => rise && [styles.pinned, { backgroundColor: liquidGlass ? undefined : color.sheet }, rise],
    [rise, color.sheet],
  )
  return (
    <View style={styles.head}>
      {onBack && (
        <Animated.View style={[styles.row, pinned]}>
          <RoundButton
            icon="chevron-left"
            iconSize={18}
            size={size.sheetButton}
            label={copy.back}
            onPress={onBack}
            glass
          />
          {scroll && !liquidGlass && <Fade color={color.sheet} />}
        </Animated.View>
      )}
      <View style={[styles.words, (onClose || action) && styles.clear]}>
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
        <Text variant="title" align="center" accessibilityRole="header" accessibilityLabel={title}>
          {keepTagsWhole(title)}
        </Text>
        {subtitle && (
          <Text tone="secondary" align="center">
            {subtitle}
          </Text>
        )}
      </View>
      {onClose && (
        <Animated.View style={[styles.close, rise]}>
          <RoundButton
            icon="close"
            iconSize={18}
            size={size.sheetButton}
            label={copy.close}
            onPress={onClose}
            glass
          />
        </Animated.View>
      )}
      {action && !onClose && (
        <Animated.View style={[styles.close, styles.action, rise]}>
          <TextButton tone="link" label={action.label} onPress={action.onPress} />
        </Animated.View>
      )}
    </View>
  )
}

/**
 * The sheet's color fading out under its back, over what scrolls under it, with its corners rounded
 * so a card goes under a rounded edge rather than a square one.
 */
function Fade({ color }: { color: string }) {
  return (
    <View style={styles.fade} pointerEvents="none">
      <Svg width="100%" height="100%" viewBox="0 0 1 1" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="sheetHeadFade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={color} stopOpacity={1} />
            <Stop offset="1" stopColor={color} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width={1} height={1} fill="url(#sheetHeadFade)" />
      </Svg>
      <Svg width={radius[16]} height={radius[16]} style={styles.cornerStart}>
        <Path d={CORNER} fill={color} />
      </Svg>
      <Svg width={radius[16]} height={radius[16]} style={styles.cornerEnd}>
        <Path d={CORNER} fill={color} />
      </Svg>
    </View>
  )
}

/** How far a scrolled sheet's back and close rise into its top padding before they stay put. */
const LIFT = space[12]

/** A fade's corner: the square outside a card's rounded corner. */
const CORNER = `M0 0H${radius[16]}A${radius[16]} ${radius[16]} 0 0 0 0 ${radius[16]}Z`

const styles = StyleSheet.create({
  head: { gap: space[24], zIndex: layer.raised },
  row: { flexDirection: "row", zIndex: layer.raised },
  pinned: {
    marginTop: -SHEET_TOP,
    paddingTop: SHEET_TOP,
    marginBottom: -space[8],
    paddingBottom: space[8],
  },
  fade: { position: "absolute", left: 0, right: 0, bottom: -space[16], height: space[16] },
  cornerStart: { position: "absolute", left: 0, top: 0 },
  cornerEnd: { position: "absolute", right: 0, top: 0, transform: [{ scaleX: -1 }] },
  words: { alignItems: "center", gap: space[4] },
  clear: { paddingHorizontal: size.sheetButton + space[8] },
  close: { position: "absolute", top: 0, right: 0, zIndex: layer.raised },
  action: { height: size.sheetButton, justifyContent: "center" },
  mark: { marginBottom: space[12] },
})
