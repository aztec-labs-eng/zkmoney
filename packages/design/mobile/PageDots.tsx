import { useEffect, useMemo, useRef } from "react"
import { PanResponder, Pressable, View, type GestureResponderHandlers } from "react-native"
import { copy } from "./PageDots.copy"
import { space } from "./tokens"
import { themedStyles } from "./theme"

export interface PageDotsProps {
  /** Each page's name, in order, which VoiceOver and TalkBack say. */
  pages: readonly string[]
  /** The index of the page that shows. */
  at: number
  /** Opens the page at `index`. */
  onPage(index: number): void
}

/**
 * A page control: a dot for each page, the one that shows dark. Tapping a dot opens its page. VoiceOver and TalkBack
 * read it as one adjustable control, whose swipe up and down step through the pages.
 */
export function PageDots({ pages, at, onPage }: PageDotsProps) {
  const styles = useStyles()
  const step = (by: number) => {
    const next = at + by
    if (next >= 0 && next < pages.length) onPage(next)
  }
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={copy.label}
      accessibilityValue={{ text: copy.value(pages[at] ?? "", at + 1, pages.length) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ nativeEvent }) =>
        step(nativeEvent.actionName === "increment" ? 1 : -1)
      }
      style={styles.row}
    >
      {pages.map((page, index) => (
        <Pressable key={page} hitSlop={HIT} onPress={() => onPage(index)} style={styles.spot}>
          <View style={[styles.dot, index === at && styles.on]} />
        </Pressable>
      ))}
    </View>
  )
}

/**
 * The swipe that pages: a sideways swipe over the view that takes these handlers opens the next page to the left, or
 * the one before to the right. A mostly upward or downward drag stays the page's scroll.
 */
export function usePageSwipe(pager: PageDotsProps): GestureResponderHandlers {
  // One responder for the view's life, so a render in the middle of a swipe keeps it.
  const latest = useRef(pager)
  useEffect(() => {
    latest.current = pager
  })
  return useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, { dx, dy }) =>
          Math.abs(dx) > SWIPE_START && Math.abs(dx) > 2 * Math.abs(dy),
        onPanResponderTerminationRequest: () => true,
        onPanResponderRelease: (_, { dx }) => {
          const { pages, at, onPage } = latest.current
          const next = at + (dx < 0 ? 1 : -1)
          if (Math.abs(dx) >= SWIPE && next >= 0 && next < pages.length) onPage(next)
        },
      }).panHandlers,
    [],
  )
}

/** How far a finger moves sideways before the swipe takes it from the page, and how far it pages, in points. */
const SWIPE_START = 12
const SWIPE = 48

/** Paper's dot and the space between two, in points. */
const DOT = 6
const HIT = { top: space[12], bottom: space[12] }

const useStyles = themedStyles(({ color }) => ({
  row: { flexDirection: "row", justifyContent: "center", paddingTop: space[10] },
  spot: { paddingHorizontal: DOT / 2, paddingVertical: space[4] },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2, backgroundColor: color.control },
  on: { backgroundColor: color.textPrimary },
}))
