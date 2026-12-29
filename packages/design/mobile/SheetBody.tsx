import { BlurView } from "expo-blur"
import { useRef, useState, type ReactNode, type Ref } from "react"
import {
  Animated,
  Keyboard,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
  type ScrollViewProps,
} from "react-native"
import type { Theme } from "../core/src/tokens"
import { GlassLens, liquidGlass } from "./Glass"
import { useReduceTransparency } from "./reduceMotion"
import { SHEET_TOP } from "./sheetHeight"
import { SheetScroll } from "./sheetScroll"
import { themedStyles, usePalette, useTheme } from "./theme"
import { radius, space } from "./tokens"

interface Props extends Pick<ScrollViewProps, "onAccessibilityEscape"> {
  ref?: Ref<ScrollViewInstance>
  /** The most the sheet may take: taller content scrolls. */
  maxHeight: number
  width: number
  /** The sheet's `footer`. */
  footer?: ReactNode
  children: ReactNode
}

/**
 * What a `Sheet` holds: its content, which scrolls when it is taller than its room, and its
 * `footer`, pinned over the content's end. Where a large text size or a short window leaves too
 * little room for both, the footer ends the content instead.
 */
export function SheetBody({
  ref,
  maxHeight,
  width,
  footer,
  onAccessibilityEscape,
  children,
}: Props) {
  const styles = useStyles()
  const { fontScale } = useWindowDimensions()
  const seeThrough = !useReduceTransparency() && Platform.OS === "ios"
  const scrolled = useRef(new Animated.Value(0)).current
  const [footHeight, setFootHeight] = useState(0)
  const [covers, setCovers] = useState(false)
  const seen = useRef({ content: 0, view: 0, y: 0 }).current
  const room = { maxHeight, width }
  const pinned = !!footer && maxHeight >= pinRoom(fontScale)
  // How far the scroll view goes on under a footer that shows it.
  const under = pinned && seeThrough ? footHeight + BELOW : 0
  const see = (change: Partial<typeof seen>) => {
    Object.assign(seen, change)
    // The content's end may lie under the footer: it is `overFooter`'s empty padding.
    setCovers(pinned && seen.content + under - seen.view - seen.y > END)
  }
  const content = (
    <Animated.ScrollView
      ref={ref}
      style={
        footer === undefined
          ? room
          : [styles.scroll, { paddingBottom: under, marginBottom: -under }]
      }
      // Lets the end scroll clear of the footer, and has VoiceOver bring a card out from under it.
      contentInset={{ bottom: under }}
      scrollIndicatorInsets={{ bottom: under }}
      bounces={false}
      keyboardShouldPersistTaps="handled"
      onAccessibilityEscape={onAccessibilityEscape}
      onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrolled } } }], {
        useNativeDriver: true,
        listener: (e: NativeSyntheticEvent<NativeScrollEvent>) =>
          see({ y: e.nativeEvent.contentOffset.y }),
      })}
      scrollEventThrottle={16}
      onContentSizeChange={(_width: number, height: number) => see({ content: height })}
      onLayout={(e: LayoutChangeEvent) => see({ view: e.nativeEvent.layout.height })}
      contentContainerStyle={[styles.body, pinned && styles.overFooter]}
    >
      <SheetScroll.Provider value={scrolled}>
        {children}
        {!pinned && footer}
      </SheetScroll.Provider>
    </Animated.ScrollView>
  )
  if (footer === undefined) return content
  return (
    <View style={room} collapsable={false} onAccessibilityEscape={onAccessibilityEscape}>
      {content}
      {pinned && (
        <View
          style={styles.footer}
          onLayout={(e) => setFootHeight(e.nativeEvent.layout.height)}
          // As a scroll view does, puts the keyboard away on a tap its button doesn't take.
          onStartShouldSetResponder={() => true}
          onResponderRelease={Keyboard.dismiss}
        >
          <Backing covers={covers} seeThrough={seeThrough} />
          {footer}
        </View>
      )}
    </View>
  )
}

/**
 * What sets a footer apart from the content that goes under it, while it `covers` any: a panel of
 * Liquid Glass from iOS 26, and a strip of blur under a line on earlier iOS. Android, and an iPhone
 * that asks for less transparency, end the content at the line.
 */
function Backing({ covers, seeThrough }: { covers: boolean; seeThrough: boolean }) {
  const styles = useStyles()
  const { color } = usePalette()
  const tint = color.glassShade + GLASS_ALPHA[useTheme()]
  if (seeThrough && liquidGlass)
    return <GlassLens lifted={covers} tint={tint} style={styles.panel} />
  if (!covers) return null
  return (
    <>
      {seeThrough && (
        <BlurView intensity={50} style={styles.strip}>
          <View style={[StyleSheet.absoluteFill, styles.film]} />
        </BlurView>
      )}
      <View style={styles.line} />
    </>
  )
}

/**
 * How strongly `glassShade` tints the glass, to keep a muted line at 4.5:1 while a card's title
 * passes behind it. iOS 27's glass is paler: it takes more in dark, and much less in light, where
 * more turns it solid.
 */
const GLASS_ALPHA: Record<Theme, string> =
  parseInt(String(Platform.Version), 10) >= 27
    ? { dark: "80", light: "33" }
    : { dark: "59", light: "99" }

/** The content's padding over a footer. */
const END = space[12]

/** How far a see-through sheet goes on below its footer: to the keyboard, or the screen's edge. */
const BELOW = space[40]

/**
 * The least room that shows a field with its error over a footer of two lines and a button. Only
 * part of it grows with the text.
 */
const pinRoom = (fontScale: number) => 194 + 122 * fontScale

const useStyles = themedStyles(({ color }) => ({
  // A scroll view grows to fill its room. Over a footer it stays as tall as its content.
  scroll: { flexGrow: 0 },
  body: { gap: space[24], padding: space[16], paddingTop: SHEET_TOP },
  // Together the `space[24]` between two items, so a sheet that shows whole looks unpinned.
  overFooter: { paddingBottom: END },
  footer: { padding: space[16], paddingTop: space[12] },
  // Set in by half the footer's padding, so its corners run along the button's.
  panel: { position: "absolute", inset: space[8], top: 0, borderRadius: radius[32] },
  strip: { position: "absolute", inset: 0, bottom: -BELOW },
  film: { backgroundColor: `${color.sheet}99` },
  line: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.divider,
  },
}))
