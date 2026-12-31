import { useEffect, useMemo, useRef, type ComponentRef } from "react"
import { PanResponder, View } from "react-native"
import { runOnUI } from "react-native-reanimated"
import type { DragProps, Point } from "./Drag"

/**
 * The drag on Android, on React Native's responder: Material's sheet lets go of a touch only when a
 * responder claims it, which gesture-handler does not. A swipe up or down moves the sheet within a
 * frame or two, so a drag that goes any way claims the touch as the finger comes down. A
 * `Pressable` child claims it first, and has to block the sheet itself with `blockNativeResponder`.
 */
export function Drag({ children, ...drag }: DragProps) {
  const view = useRef<ComponentRef<typeof View>>(null)
  /** Where the child starts across and down the page or the sheet, which the finger's place counts from. */
  const origin = useRef<Point>({ x: 0, y: 0 })
  /** Where the finger came down on the page or the sheet. */
  const down = useRef<Point>({ x: 0, y: 0 })
  /** The finger that drags, which another one that comes down leaves in charge. */
  const finger = useRef<number>(undefined)
  const latest = useRef(drag)
  useEffect(() => {
    latest.current = drag
  })
  const pan = useMemo(() => {
    const local = ({ x, y }: Point): Point => ({ x: x - origin.current.x, y: y - origin.current.y })
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: ({ nativeEvent }) => {
        if (nativeEvent.touches.length === 1)
          down.current = { x: nativeEvent.pageX, y: nativeEvent.pageY }
        return false
      },
      onStartShouldSetPanResponder: () => latest.current.enabled && !latest.current.sideways,
      onMoveShouldSetPanResponder: (_, { dx, dy }) => {
        const { enabled, sideways } = latest.current
        if (!enabled) return false
        return sideways
          ? Math.abs(dx) > DRAG_START && Math.abs(dx) > Math.abs(dy)
          : Math.hypot(dx, dy) > DRAG_START
      },
      onPanResponderGrant: ({ nativeEvent }) => {
        const touch = nativeEvent.touches[0]
        finger.current = touch?.identifier
        if (!touch) return
        view.current?.measure((_x, _y, _width, _height, pageX, pageY) => {
          origin.current = { x: pageX, y: pageY }
          runOnUI(latest.current.onStart)(
            local({ x: touch.pageX, y: touch.pageY }),
            local(down.current),
          )
        })
      },
      onPanResponderMove: ({ nativeEvent }) => {
        const touch = nativeEvent.touches.find(({ identifier }) => identifier === finger.current)
        if (touch) runOnUI(latest.current.onMove)(local({ x: touch.pageX, y: touch.pageY }))
      },
      onPanResponderRelease: (_, { vx }) => runOnUI(latest.current.onEnd)(vx * 1000),
      onPanResponderTerminate: () => runOnUI(latest.current.onEnd)(undefined),
      onPanResponderTerminationRequest: () => false,
    })
  }, [])
  return (
    <View ref={view} {...pan.panHandlers}>
      {children}
    </View>
  )
}

/**
 * How far a finger moves before it drags, in points: under the 8 that Material's sheet waits for,
 * since the claim reaches the sheet a frame or two later.
 */
const DRAG_START = 3
