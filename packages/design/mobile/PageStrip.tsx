import { useEffect, useRef, useState, type ReactNode } from "react"
import { StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from "react-native"
import { GestureDetector, usePanGesture } from "react-native-gesture-handler"
import Animated, {
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated"
import { PageDots, pageCommit, slideTo, type PageDotsProps, type PageMotion } from "./PageDots"
import { fadeShare, pageTarget, rubberBand, stripHeight } from "./pager"
import { space } from "./tokens"

/**
 * Pages side by side, such as the tab bar's balances, with the page dots under them. A sideways
 * swipe slides them with the finger and lets go into a spring, a flick pages however short, and the
 * pages resist past the first and the last. A mostly upward or downward drag stays the page's scroll.
 * The page opens as the finger lets go, while the spring settles. With Reduce Motion nothing follows
 * the finger: the swipe and the dots cross-fade the page in place. The strip takes the height of the
 * pages it lies between. VoiceOver and TalkBack reach only the page that shows, and the dots.
 */
export function PageStrip({
  pager,
  children,
}: {
  pager: PageDotsProps
  /** Page `index`'s content. */
  children(index: number): ReactNode
}) {
  const { pages, at, slide } = pager
  const count = pages.length
  // A page moves a window's width, so it leaves the screen as the next one comes, as the finger moves.
  const { width } = useWindowDimensions()
  const motion: PageMotion = {
    position: slide.position,
    leaving: slide.leaving,
    fade: slide.fade,
    reduce: slide.reduce,
  }
  const { position, reduce } = motion
  const start = useSharedValue(0)
  const from = useSharedValue(0)
  const latest = useRef(pager)
  useEffect(() => {
    latest.current = pager
  })
  const commit = (index: number) => pageCommit(latest.current, index)
  const swipe = usePanGesture({
    enabled: count > 1,
    activeOffsetX: [-SWIPE_START, SWIPE_START],
    failOffsetY: [-SWIPE_START, SWIPE_START],
    onActivate: () => {
      "worklet"
      cancelAnimation(position)
      start.value = position.value
      from.value = Math.min(count - 1, Math.max(0, Math.round(position.value)))
    },
    onUpdate: (event) => {
      "worklet"
      if (!reduce.value)
        position.value = rubberBand(start.value - event.translationX / width, count)
    },
    onDeactivate: (event) => {
      "worklet"
      const target = event.canceled
        ? from.value
        : pageTarget(from.value, start.value - event.translationX / width, event.velocityX, count)
      slideTo(motion, target, -event.velocityX / width)
      runOnJS(commit)(target)
    },
  })
  // Until every page has its height, the page that shows sizes the strip and the others lie over it.
  const heights = useRef(pages.map(() => 0))
  const measured = useSharedValue(heights.current)
  const [ready, setReady] = useState(false)
  const onHeight = (index: number) => (event: LayoutChangeEvent) => {
    heights.current = pages.map((_, page) =>
      page === index ? event.nativeEvent.layout.height : heights.current[page] ?? 0,
    )
    measured.value = heights.current
    if (!ready && heights.current.every((height) => height > 0)) setReady(true)
  }
  const sized = useAnimatedStyle(() =>
    ready
      ? {
          height: stripHeight(
            measured.value,
            reduce.value ? Math.round(position.value) : position.value,
          ),
        }
      : {},
  )
  return (
    <GestureDetector gesture={swipe}>
      <View style={styles.swipe}>
        <Animated.View style={sized}>
          {pages.map((page, index) => (
            <StripPage
              key={page}
              index={index}
              shown={index === at}
              over={ready || index !== at}
              width={width}
              motion={motion}
              onLayout={onHeight(index)}
            >
              {children(index)}
            </StripPage>
          ))}
        </Animated.View>
        {count > 1 && <PageDots {...pager} />}
      </View>
    </GestureDetector>
  )
}

/** One page of the strip, a window's width from the next. */
function StripPage({
  index,
  shown,
  over,
  width,
  motion,
  onLayout,
  children,
}: {
  index: number
  /** The page that shows, the one VoiceOver and TalkBack reach. */
  shown: boolean
  /** It lies over the strip, rather than sizing it. */
  over: boolean
  width: number
  motion: PageMotion
  onLayout(event: LayoutChangeEvent): void
  children: ReactNode
}) {
  const { position, leaving, fade, reduce } = motion
  const slid = useAnimatedStyle(() =>
    reduce.value
      ? {
          opacity: fadeShare(index, Math.round(position.value), leaving.value, fade.value),
          transform: [{ translateX: 0 }],
        }
      : { opacity: 1, transform: [{ translateX: (index - position.value) * width }] },
  )
  return (
    <Animated.View
      style={[over && styles.over, slid]}
      onLayout={onLayout}
      pointerEvents={shown ? "box-none" : "none"}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
    >
      {children}
    </Animated.View>
  )
}

/** How far a finger moves sideways before the swipe takes it from the page, in points. */
const SWIPE_START = 12

const styles = StyleSheet.create({
  swipe: { gap: space[12] },
  over: { position: "absolute", top: 0, left: 0, right: 0 },
})
