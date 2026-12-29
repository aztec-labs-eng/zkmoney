import { useEffect, useMemo, useRef, type ComponentRef } from "react"
import { PanResponder, View } from "react-native"
import { runOnUI } from "react-native-reanimated"
import type { SidewaysDragProps } from "./SidewaysDrag"

/**
 * The drag on Android, on React Native's responder: Material's sheet lets go of a touch only when a
 * responder claims it, which gesture-handler does not.
 */
export function SidewaysDrag({ children, ...drag }: SidewaysDragProps) {
  const view = useRef<ComponentRef<typeof View>>(null)
  /** Where the child starts across the page or the sheet, which the finger's place counts from. */
  const left = useRef(0)
  /** The finger that drags, which another one that comes down leaves in charge. */
  const finger = useRef<number>(undefined)
  const latest = useRef(drag)
  useEffect(() => {
    latest.current = drag
  })
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, { dx, dy }) =>
          latest.current.enabled && Math.abs(dx) > DRAG_START && Math.abs(dx) > Math.abs(dy),
        onPanResponderGrant: ({ nativeEvent }) => {
          const touch = nativeEvent.touches[0]
          finger.current = touch?.identifier
          if (!touch) return
          view.current?.measure((_x, _y, _width, _height, pageX) => {
            left.current = pageX
            runOnUI(latest.current.onStart)(touch.pageX - pageX)
          })
        },
        onPanResponderMove: ({ nativeEvent }) => {
          const touch = nativeEvent.touches.find(({ identifier }) => identifier === finger.current)
          if (touch) runOnUI(latest.current.onMove)(touch.pageX - left.current)
        },
        onPanResponderRelease: (_, { vx }) => runOnUI(latest.current.onEnd)(vx * 1000),
        onPanResponderTerminate: () => runOnUI(latest.current.onEnd)(undefined),
        onPanResponderTerminationRequest: () => false,
      }),
    [],
  )
  return (
    <View ref={view} {...pan.panHandlers}>
      {children}
    </View>
  )
}

/**
 * How far a finger moves sideways before it drags, in points: under the 8 that Material's sheet
 * waits for, since the claim reaches the sheet a frame or two later.
 */
const DRAG_START = 3
