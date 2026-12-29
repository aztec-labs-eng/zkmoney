import { useRef, type ReactNode, type Ref } from "react"
import {
  Animated,
  Keyboard,
  useWindowDimensions,
  View,
  type ScrollViewInstance,
  type ScrollViewProps,
} from "react-native"
import { SHEET_TOP } from "./sheetHeight"
import { SheetScroll } from "./sheetScroll"
import { themedStyles } from "./theme"
import { space } from "./tokens"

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
 * `footer`, pinned under it. The content fades out where it goes under the footer. Where a large text
 * size or a short window leaves too little room for both, the footer ends the content instead.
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
  const scrolled = useRef(new Animated.Value(0)).current
  const room = { maxHeight, width }
  const pinned = !!footer && maxHeight >= pinRoom(fontScale)
  const content = (
    <Animated.ScrollView
      ref={ref}
      style={footer === undefined ? room : styles.scroll}
      bounces={false}
      keyboardShouldPersistTaps="handled"
      onAccessibilityEscape={onAccessibilityEscape}
      onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrolled } } }], {
        useNativeDriver: true,
      })}
      scrollEventThrottle={16}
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
          // As a scroll view does, puts the keyboard away on a tap its button doesn't take.
          onStartShouldSetResponder={() => true}
          onResponderRelease={Keyboard.dismiss}
        >
          <View style={styles.fade} pointerEvents="none" />
          {footer}
        </View>
      )}
    </View>
  )
}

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
  overFooter: { paddingBottom: space[16] },
  footer: { padding: space[16], paddingTop: space[8] },
  fade: {
    position: "absolute",
    left: 0,
    right: 0,
    top: -space[16],
    height: space[16],
    backgroundImage: `linear-gradient(to top, ${color.sheet}, ${color.sheet}00)`,
  },
}))
