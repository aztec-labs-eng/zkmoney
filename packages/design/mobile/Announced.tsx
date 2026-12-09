import { useEffect } from "react"
import { AccessibilityInfo } from "react-native"
import { Text, type DsTextProps } from "./Text"

/** Text that appears after an action. VoiceOver reads it out, since its focus is elsewhere. */
export function Announced({ children, ...text }: DsTextProps & { children: string }) {
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(children)
  }, [children])
  return <Text {...text}>{children}</Text>
}
