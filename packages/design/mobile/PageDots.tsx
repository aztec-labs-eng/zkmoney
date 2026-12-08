import { useEffect, useMemo, useRef } from "react"
import { Pressable, View } from "react-native"
import Animated, {
  cancelAnimation,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated"
import { copy } from "./PageDots.copy"
import { fadeShare, PAGE_SPRING, pageShare } from "./pager"
import { useReduceMotion } from "./reduceMotion"
import { motion, space } from "./tokens"
import { themedStyles } from "./theme"

/** Where the pages stand while they slide, as the UI thread animates it. */
export interface PageMotion {
  /** The page that shows, or a fraction between two while they slide. */
  position: SharedValue<number>
  /** With Reduce Motion: the page fading out, and how far the page that comes has faded in, from 0 to 1. */
  leaving: SharedValue<number>
  fade: SharedValue<number>
  /** Whether the phone asks for less motion, so the pages fade in place of sliding. */
  reduce: SharedValue<boolean>
}

/**
 * The slide between pages that sit in different tabs, as the tab bar's balances do: `usePageSlide`
 * makes it once, above the tabs, so a slide that switches the tab carries on in the new one.
 */
export interface PageSlide extends PageMotion {
  /** The page the last slide or dot went to. A page opened another way, as from the tab bar, shows at once. */
  toward: { current: number }
}

export interface PageDotsProps {
  /** Each page's name, in order, which VoiceOver and TalkBack say. */
  pages: readonly string[]
  /** The index of the page that shows. */
  at: number
  /** Opens the page at `index`. */
  onPage(index: number): void
  /** Where the pages stand: `usePageSlide`'s. */
  slide: PageSlide
}

/**
 * The slide between the pages, at page `at`. When `at` changes with no slide or dot behind it, as a
 * tap on the tab bar does, the pages stand on it at once.
 */
export function usePageSlide(at: number): PageSlide {
  const position = useSharedValue(at)
  const leaving = useSharedValue(at)
  const fade = useSharedValue(1)
  const reduce = useSharedValue(true)
  const toward = useRef(at)
  const reduceMotion = useReduceMotion()
  useEffect(() => {
    reduce.value = reduceMotion
  }, [reduce, reduceMotion])
  useEffect(() => {
    if (toward.current === at) return
    toward.current = at
    cancelAnimation(position)
    cancelAnimation(fade)
    position.value = at
    leaving.value = at
    fade.value = 1
  }, [at, position, leaving, fade])
  return useMemo(
    () => ({ position, leaving, fade, reduce, toward }),
    [position, leaving, fade, reduce],
  )
}

/**
 * Takes the pages to `index`: a spring from where they stand, leaving at `velocity` pages a second,
 * or with Reduce Motion a cross-fade from the page that showed.
 */
export function slideTo(
  { position, leaving, fade, reduce }: PageMotion,
  index: number,
  velocity: number,
) {
  "worklet"
  if (!reduce.value) {
    position.value = withSpring(index, {
      ...PAGE_SPRING,
      velocity,
      reduceMotion: ReduceMotion.Never,
    })
    return
  }
  const from = Math.round(position.value)
  position.value = index
  if (from === index) return
  leaving.value = from
  fade.value = 0
  fade.value = withTiming(1, { duration: motion.pageFade, reduceMotion: ReduceMotion.Never })
}

/** Records that the pages go to `index`, and opens it unless it shows already. */
export function pageCommit({ at, onPage, slide }: PageDotsProps, index: number) {
  slide.toward.current = index
  if (index !== at) onPage(index)
}

/**
 * A page control: a dot for each page, the one that shows dark. The dark blends from dot to dot as
 * the pages slide. Tapping a dot slides to its page. VoiceOver and TalkBack read it as one adjustable
 * control, whose swipe up and down step through the pages.
 */
export function PageDots(pager: PageDotsProps) {
  const { pages, at, slide } = pager
  const styles = useStyles()
  const motion = {
    position: slide.position,
    leaving: slide.leaving,
    fade: slide.fade,
    reduce: slide.reduce,
  }
  const go = (index: number) => {
    if (index < 0 || index >= pages.length || index === slide.toward.current) return
    slideTo(motion, index, 0)
    pageCommit(pager, index)
  }
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={copy.label}
      accessibilityValue={{ text: copy.value(pages[at] ?? "", at + 1, pages.length) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ nativeEvent }) =>
        go(at + (nativeEvent.actionName === "increment" ? 1 : -1))
      }
      style={styles.row}
    >
      {pages.map((page, index) => (
        <Pressable key={page} hitSlop={HIT} onPress={() => go(index)} style={styles.spot}>
          <View style={styles.dot}>
            <Lit index={index} motion={motion} />
          </View>
        </Pressable>
      ))}
    </View>
  )
}

/** The dark over dot `index`, as much of it as its page shows. */
function Lit({ index, motion }: { index: number; motion: PageMotion }) {
  const styles = useStyles()
  const { position, leaving, fade, reduce } = motion
  const lit = useAnimatedStyle(() => ({
    opacity: reduce.value
      ? fadeShare(index, Math.round(position.value), leaving.value, fade.value)
      : pageShare(index, position.value),
  }))
  return <Animated.View style={[styles.on, lit]} />
}

/** Paper's dot and the space between two, in points. */
const DOT = 6
const HIT = { top: space[12], bottom: space[12] }

const useStyles = themedStyles(({ color }) => ({
  row: { flexDirection: "row", justifyContent: "center", paddingTop: space[10] },
  spot: { paddingHorizontal: DOT / 2, paddingVertical: space[4] },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2, backgroundColor: color.control },
  on: { flex: 1, borderRadius: DOT / 2, backgroundColor: color.textPrimary },
}))
