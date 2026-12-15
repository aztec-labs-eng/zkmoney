import { useRef, type ReactNode } from "react"
import { Pressable } from "react-native"
import { haptic } from "@obsidion/mobile-ds"
import { DEMO_ENTRY } from "../../logic/demo/demoEntry"

/**
 * The way in's title, which a hold of `DEMO_ENTRY.ms` opens the demo from. Nothing shows the hold:
 * the App Review notes describe it. The phone taps once when the hold registers, and the demo opens
 * as the finger lifts: a screen taken down under a touch leaves iOS to drop the next tap. Without
 * `onDemo`, or with the link entry, the title alone.
 */
export function DemoHold({ onDemo, children }: { onDemo?(): void; children: ReactNode }) {
  const held = useRef(false)
  if (!onDemo || DEMO_ENTRY.kind !== "hold") return children
  return (
    <Pressable
      accessible={false}
      delayLongPress={DEMO_ENTRY.ms}
      onPressIn={() => (held.current = false)}
      onLongPress={() => {
        held.current = true
        haptic("held")
      }}
      onPressOut={() => held.current && onDemo()}
    >
      {children}
    </Pressable>
  )
}
