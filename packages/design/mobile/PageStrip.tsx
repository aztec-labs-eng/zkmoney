import { useEffect, useRef, type ReactNode } from "react"
import { StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from "react-native"
import { GestureDetector, usePanGesture } from "react-native-gesture-handler"
import Animated, {
  cancelAnimation,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated"
import { PageDots, pageCommit, slideTo, type PageDotsProps, type PageMotion } from "./PageDots"
import { fadeShare, pageTarget, rubberBand, slideHeight, withHeight } from "./pager"
import { space } from "./tokens"

/**
 * Pages side by side, such as the tab bar's balances, with the page dots under them. They follow a
 * sideways swipe and spring to a page as the finger lets go, a flick pages, and they resist past
 * either end. A mostly vertical drag stays the page's scroll. With Reduce Motion the page cross-fades
 * in place. VoiceOver and TalkBack reach only the page that shows, and the dots.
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
  const { position, leaving, fade, reduce, heights } = slide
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
      slideTo({ position, leaving, fade, reduce }, target, -event.velocityX / width)
      runOnJS(commit)(target)
    },
  })
  // The page that shows stays in the strip's flow and the others lie over it, so the strip has a height
  // before the UI thread gives it one. Once every page has its height, the slide sizes the strip.
  const onHeight = (index: number) => (event: LayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout
    heights.modify((measured) => {
      "worklet"
      return withHeight(measured, count, index, height)
    })
  }
  // A page opened another way, as from the tab bar, shows before the slide cuts to it, so a strip
  // that first shows then stands on that page until the slide gets there.
  const cut = useSharedValue(slide.toward.current === at ? -1 : at)
  useAnimatedReaction(
    () => position.value === cut.value,
    (landed) => {
      if (landed) cut.value = -1
    },
  )
  const sized = useAnimatedStyle(() => {
    const standing =
      cut.value >= 0 ? cut.value : reduce.value ? Math.round(position.value) : position.value
    const height = slideHeight(heights.value, standing)
    return height === undefined ? {} : { height }
  })
  return (
    <GestureDetector gesture={swipe}>
      <View style={styles.swipe}>
        <Animated.View style={sized}>
          {pages.map((page, index) => (
            <StripPage
              key={page}
              index={index}
              shown={index === at}
              width={width}
              motion={slide}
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
  width,
  motion,
  onLayout,
  children,
}: {
  index: number
  /** The page that shows, the one VoiceOver and TalkBack reach, and the one in the strip's flow. */
  shown: boolean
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
      style={[!shown && styles.over, slid]}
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
