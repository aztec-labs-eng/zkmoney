import type { ReactElement } from "react"
import { GestureDetector, usePanGesture } from "react-native-gesture-handler"
import { runOnJS } from "react-native-reanimated"

/**
 * What the drag calls, each a worklet but `onHold`. `x` is the finger's place across the child, in
 * points.
 */
export interface SidewaysDragProps {
  enabled: boolean
  /** On iOS, a finger came down on the child, or it left or turned out to swipe up or down. */
  onHold(held: boolean): void
  onStart(x: number): void
  onMove(x: number): void
  /** It lifted at `velocity`, in points a second, or the phone took the touch away. */
  onEnd(velocity: number | undefined): void
  children: ReactElement
}

/**
 * A finger dragging sideways over its child, inside a sheet too: once the drag starts, the sheet
 * neither scrolls nor closes, wherever the finger wanders. A swipe up or down stays the page's, and
 * a tap the child's. On iOS a native recognizer keeps the sheet's own out.
 */
export function SidewaysDrag({
  enabled,
  onHold,
  onStart,
  onMove,
  onEnd,
  children,
}: SidewaysDragProps) {
  const drag = usePanGesture({
    enabled,
    maxPointers: 1,
    activeOffsetX: [-DRAG_START, DRAG_START],
    failOffsetY: [-SWIPE_START, SWIPE_START],
    onBegin: () => {
      "worklet"
      runOnJS(onHold)(true)
    },
    onActivate: (event) => {
      "worklet"
      onStart(event.x)
    },
    onUpdate: (event) => {
      "worklet"
      onMove(event.x)
    },
    onDeactivate: (event) => {
      "worklet"
      onEnd(event.canceled ? undefined : event.velocityX)
    },
    onFinalize: () => {
      "worklet"
      runOnJS(onHold)(false)
    },
  })
  return <GestureDetector gesture={drag}>{children}</GestureDetector>
}

/** How far a finger moves sideways before it drags, in points. */
const DRAG_START = 6
/** How far it moves up or down first to leave the touch to the page. */
const SWIPE_START = 10
