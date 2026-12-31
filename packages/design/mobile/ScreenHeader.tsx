import { useContext, useLayoutEffect, type ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import type { IconName } from "./Icon"
import { Pin } from "./PinnedHead"
import { RoundButton } from "./RoundButton"
import { Text } from "./Text"
import { space } from "./tokens"

/** A button at a page head's end that shows its icon alone. */
export interface ScreenHeaderAction {
  icon: IconName
  /** What VoiceOver reads. */
  label: string
  disabled?: boolean
  /** A dot on its corner, as while filters are on. `label` says what it means. */
  dot?: boolean
  onPress(): void
}

/**
 * A page's head: a back button and the page's title beside it. `closes` puts a close button in the
 * back button's place, for a page that opens over the others, such as the scanner. `actions` end the
 * head as round buttons like the back button, and `children` with anything else, such as a page's
 * count. Inside a `PinnedHead` on iOS 26, the head stands over the page in place of its flow, and its
 * buttons are glass.
 */
export function ScreenHeader({
  title,
  backLabel,
  onBack,
  closes,
  actions,
  children,
}: {
  title: string
  backLabel: string
  onBack(): void
  closes?: boolean
  /** No two share an icon, which is their React key. */
  actions?: readonly ScreenHeaderAction[]
  children?: ReactNode
}) {
  const pin = useContext(Pin)
  const head = (
    <View style={styles.head}>
      <RoundButton
        icon={closes ? "close" : "chevron-left"}
        label={backLabel}
        glass={!!pin}
        onPress={onBack}
      />
      <Text variant="page" accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {(children || actions) && (
        <View style={styles.aside}>
          {children}
          {actions?.map((action) => (
            <RoundButton key={action.icon} {...action} glass={!!pin} />
          ))}
        </View>
      )}
    </View>
  )
  useLayoutEffect(() => {
    if (!pin) return
    pin(head)
    return () => pin(undefined)
  })
  return pin ? null : head
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: space[16] },
  title: { flex: 1 },
  aside: { flexDirection: "row", alignItems: "center", gap: space[12] },
})
