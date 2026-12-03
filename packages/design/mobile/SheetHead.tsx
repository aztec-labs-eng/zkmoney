import { useContext, useMemo, type ReactNode } from "react"
import { Animated, Pressable, StyleSheet, View } from "react-native"
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg"
import { liquidGlass } from "./Glass"
import { pressable } from "./pressable"
import { RoundButton } from "./RoundButton"
import { copy } from "./SheetHead.copy"
import { SheetScroll } from "./sheetScroll"
import { Text } from "./Text"
import { usePalette } from "./theme"
import { layer, radius, size, space } from "./tokens"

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

/**
 * A sheet's head: back and close on a row of their own, then a mark, the title and the line under it.
 * In a `Sheet` that scrolls, the row rises toward the sheet's top and stays there, so back and close
 * stay in view while the rest scrolls under them, as when the keyboard scrolls the sheet to its end.
 * From iOS 26 they are Liquid Glass over what scrolls. Earlier iOS and Android set them on a strip of
 * the sheet's color that fades out below it with rounded corners.
 */
export function SheetHead({
  title,
  subtitle,
  mark,
  markAction,
  action,
  onBack,
  onClose,
}: SheetHeadProps) {
  const { color } = usePalette()
  const scroll = useContext(SheetScroll)
  const pinned = useMemo(
    () =>
      scroll && [
        styles.pinned,
        {
          backgroundColor: liquidGlass ? undefined : color.sheet,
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
      ],
    [scroll, color.sheet],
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
              glass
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
              glass
            />
          )}
          {scroll && !liquidGlass && <Fade color={color.sheet} />}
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

/**
 * The sheet's color fading out under its back and close, over what scrolls under them, with its
 * corners rounded so a card goes under a rounded edge rather than a square one.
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
  corners: { flexDirection: "row", justifyContent: "space-between", zIndex: layer.raised },
  pinned: {
    marginTop: -space[24],
    paddingTop: space[24],
    marginBottom: -space[8],
    paddingBottom: space[8],
  },
  fade: { position: "absolute", left: 0, right: 0, bottom: -space[16], height: space[16] },
  cornerStart: { position: "absolute", left: 0, top: 0 },
  cornerEnd: { position: "absolute", right: 0, top: 0, transform: [{ scaleX: -1 }] },
  words: { alignItems: "center", gap: space[4] },
  mark: { marginBottom: space[12] },
  titleRow: { alignSelf: "stretch", flexDirection: "row", alignItems: "center", gap: space[12] },
  // The title keeps its width; the action beside it gives way.
  title: { flexGrow: 1, flexShrink: 0 },
})
