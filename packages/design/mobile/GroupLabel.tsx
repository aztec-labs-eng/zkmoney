import { Text } from "./Text"

/** The label over a group of rows, such as a day's in Activity. */
export function GroupLabel({ children }: { children: string }) {
  return (
    <Text variant="captionMed" tone="secondary" accessibilityRole="header">
      {children}
    </Text>
  )
}
