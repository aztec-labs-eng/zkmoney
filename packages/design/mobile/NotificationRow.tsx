import { Pressable, View } from "react-native"
import { Disc } from "./Disc"
import type { IconName } from "./Icon"
import { pressable } from "./pressable"
import { GradientSpinner } from "./Spinner"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles } from "./theme"

export interface NotificationRowProps {
  title: string
  description: string
  /** Such as "09 November, 15:39". */
  timestamp: string
  /** The disc before the title, or `pending` for a spinner while its work runs. */
  mark: { icon: IconName; tone: "brand" | "bad" } | "pending"
  /** For an entry not yet seen, the word VoiceOver reads; a dot follows the time. */
  unread?: string
  onPress?(): void
}

/** An entry of the notifications list, on its own tile: what happened, and when. */
export function NotificationRow({
  title,
  description,
  timestamp,
  mark,
  unread,
  onPress,
}: NotificationRowProps) {
  const styles = useStyles()
  const body = (
    <>
      {mark === "pending" ? (
        <GradientSpinner size={size.notificationMark} />
      ) : (
        <Disc icon={mark.icon} tone={mark.tone} size={size.notificationMark} />
      )}
      <View style={styles.text}>
        <Text variant="bodyMed" numberOfLines={1}>
          {title}
        </Text>
        <Text variant="fine" tone="secondary" numberOfLines={2}>
          {description}
        </Text>
      </View>
      <View style={styles.when}>
        <Text variant="micro" tone="secondary" maxFontSizeMultiplier={1.3}>
          {timestamp}
        </Text>
        {unread && <View style={styles.dot} />}
      </View>
    </>
  )
  const label = [unread, title, description, timestamp].filter(Boolean).join(", ")
  if (!onPress)
    return (
      <View style={styles.row} accessible accessibilityLabel={label}>
        {body}
      </View>
    )
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && pressable.pressed]}
    >
      {body}
    </Pressable>
  )
}

const useStyles = themedStyles(({ color }) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[12],
    padding: space[12],
    borderRadius: radius[16],
    backgroundColor: color.tile,
  },
  text: { flex: 1, minWidth: 0, gap: space[2] },
  when: { flexDirection: "row", alignItems: "center", gap: space[8] },
  dot: {
    width: size.dot,
    height: size.dot,
    borderRadius: radius.full,
    backgroundColor: color.good,
  },
}))
