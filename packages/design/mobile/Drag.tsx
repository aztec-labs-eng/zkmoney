import type { ReactElement } from "react"
import { GestureDetector, usePanGesture } from "react-native-gesture-handler"
import { runOnJS, useSharedValue } from "react-native-reanimated"

/** A finger's place over the child, in points from its top left corner. */
export interface Point {
  x: number
  y: number
}

/** What the drag calls, each a worklet but `onHold`. */
export interface DragProps {
  enabled: boolean
  /** Only a sideways finger drags, and a swipe up or down stays the page's. Else it drags any way. */
  sideways?: boolean
  /** On iOS, a finger came down on the child, or it left or turned out to swipe up or down. */
  onHold?(held: boolean): void
  /** The drag starts with the finger at `at`, a few points from `from`, where it came down. */
  onStart(at: Point, from: Point): void
  onMove(at: Point): void
  /** It lifted at `velocity`, in points a second sideways, or the phone took the touch away. */
  onEnd(velocity: number | undefined): void
  children: ReactElement
}

/**
 * A finger dragging over its child, inside a sheet too: once the drag starts, the sheet neither
 * scrolls nor closes, wherever the finger wanders. A tap stays the child's. On iOS a native
 * recognizer keeps the sheet's own out.
 */
export function Drag({ enabled, sideways, onHold, onStart, onMove, onEnd, children }: DragProps) {
  const from = useSharedValue<Point>({ x: 0, y: 0 })
  const drag = usePanGesture({
    enabled,
    maxPointers: 1,
    activeOffsetX: eitherWay(DRAG_START),
    activeOffsetY: eitherWay(sideways ? NEVER : DRAG_START),
    failOffsetY: eitherWay(sideways ? SWIPE_START : NEVER),
    onBegin: ({ x, y }) => {
      "worklet"
      from.value = { x, y }
      if (onHold) runOnJS(onHold)(true)
    },
    onActivate: ({ x, y }) => {
      "worklet"
      onStart({ x, y }, from.value)
    },
    onUpdate: ({ x, y }) => {
      "worklet"
      onMove({ x, y })
    },
    onDeactivate: (event) => {
      "worklet"
      onEnd(event.canceled ? undefined : event.velocityX)
    },
    onFinalize: () => {
      "worklet"
      if (onHold) runOnJS(onHold)(false)
    },
  })
  return <GestureDetector gesture={drag}>{children}</GestureDetector>
}

/** How far a finger moves before it drags, in points. */
const DRAG_START = 6
/** How far it moves up or down first to leave a sideways drag's touch to the page. */
const SWIPE_START = 10
/** Farther than a finger can move. */
const NEVER = 10_000

const eitherWay = (points: number): [number, number] => [-points, points]
