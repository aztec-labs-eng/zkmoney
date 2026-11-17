import { Pressable, StyleSheet, View } from "react-native"
import { Avatar } from "./Avatar"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { badge, color, radius, size, space, type } from "./tokens"

export interface ChatBubbleProps {
  /** `right` is the user's own transfer; `left` is the other person's. */
  side: "left" | "right"
  /** Where the transfer stands: the pill's icon, the mark by the time, a failed one's struck amount. */
  state: "done" | "pending" | "failed"
  /** In the pill: Sent, Received, Pending, Failed. */
  label: string
  /** Signed dollars. */
  amount: string
  memo?: string
  /** When it was made, or its state's word. */
  time: string
  /** Who the avatar beside the bubble is. */
  avatar: { name: string; colorKey?: string }
  accessibilityLabel: string
  onPress(): void
}

const PILL: Record<ChatBubbleProps["state"], (side: ChatBubbleProps["side"]) => IconName> = {
  done: (side) => (side === "right" ? "forward" : "reply"),
  pending: () => "clock-outline",
  failed: () => "reply-slash",
}

/** A transfer in a contact's chat: the web's `ChatBubble`, without a request's buttons. */
export function ChatBubble({
  side,
  state,
  label,
  amount,
  memo,
  time,
  avatar,
  accessibilityLabel,
  onPress,
}: ChatBubbleProps) {
  const right = side === "right"
  const failed = state === "failed"
  const pillColor = failed ? badge.failed.text : color.textPrimary
  return (
    <View style={[styles.row, right && styles.rowRight]}>
      <Avatar name={avatar.name} colorKey={avatar.colorKey} size={size.chatAvatar} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        onPress={onPress}
        style={({ pressed }) => [
          styles.bubble,
          right ? styles.bubbleRight : styles.bubbleLeft,
          pressed && pressable.pressed,
        ]}
      >
        <View style={[styles.pill, failed && styles.pillFailed]}>
          <Text variant="fineMed" style={{ color: pillColor }}>
            {label}
          </Text>
          <Icon name={PILL[state](side)} size={size.badgeIcon} color={pillColor} />
        </View>
        <Text style={[type.bubble, styles.amount, failed && styles.struck]}>{amount}</Text>
        {memo && (
          <Text variant="body" tone="secondary" align={right ? "right" : "left"}>
            {memo}
          </Text>
        )}
        <View style={styles.time}>
          <Text variant="fineMed" tone="secondary">
            {time}
          </Text>
          {state === "pending" && (
            <Icon name="check" size={size.hashIcon} color={color.textSecondary} />
          )}
          {state === "done" && (
            <Icon name={right ? "double-check" : "check"} size={size.hashIcon} color={color.good} />
          )}
        </View>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-end", gap: space[4] },
  rowRight: { flexDirection: "row-reverse" },
  bubble: {
    minWidth: size.bubbleMin,
    maxWidth: size.bubbleMax,
    gap: space[8],
    padding: space[12],
    borderRadius: radius[12],
  },
  bubbleLeft: {
    alignItems: "flex-start",
    borderBottomLeftRadius: 0,
    backgroundColor: color.pill,
  },
  bubbleRight: {
    alignItems: "flex-end",
    borderBottomRightRadius: 0,
    backgroundColor: color.group,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingHorizontal: space[8],
    paddingVertical: space[2],
    borderRadius: radius.full,
    backgroundColor: color.glass,
  },
  pillFailed: { backgroundColor: badge.failed.fill },
  amount: { color: color.textPrimary },
  struck: { textDecorationLine: "line-through" },
  time: { flexDirection: "row", alignItems: "center", gap: space[8] },
})
