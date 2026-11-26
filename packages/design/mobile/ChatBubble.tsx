import { Pressable, View } from "react-native"
import { Avatar } from "./Avatar"
import { Button } from "./Button"
import { Icon } from "./Icon"
import { pressable } from "./pressable"
import { GradientSpinner } from "./Spinner"
import { Text } from "./Text"
import { radius, size, space, type } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/** One of an open request's buttons. */
export interface ChatBubbleAction {
  label: string
  onPress(): void
  /** The quieter of the two. The last one is the main action unless it is secondary. */
  secondary?: boolean
  disabled?: boolean
  busy?: boolean
}

export interface ChatBubbleProps {
  /** `right` is the user's own; `left` is the other person's. */
  side: "left" | "right"
  /** In the pill: Sent, Received, Pending, Owes you, You owe, You paid, Declined. */
  label: string
  icon: "reply" | "forward" | "clock" | "clock-outline" | "reply-slash" | "check"
  /** The pill's color: gold for an open request, green for one the user paid, red for an error. */
  tone: "plain" | "request" | "settled" | "error"
  /** A declined request, or a failed or cancelled transfer. */
  struck?: boolean
  /** Signed dollars, or a request's unsigned. */
  amount: string
  memo?: string
  /** When it was made, or its state's word. An open request shows its buttons instead. */
  time: string
  /** By the time: a spinner while the proof runs, one tick once the node has it, two once mined. */
  tick: "none" | "proving" | "sent" | "mined"
  /** Who the avatar beside the bubble is. */
  avatar: { name: string }
  /** What VoiceOver says for a bubble that opens its detail. Another reads its words. */
  accessibilityLabel?: string
  /** Opens its detail. A bubble without one opens nothing. */
  onPress?(): void
  /** An open request's buttons, which take the time's place. */
  actions?: ChatBubbleAction[]
}

/** A transfer or a request in a contact's chat: the web's `ChatBubble`. */
export function ChatBubble({
  side,
  label,
  icon,
  tone,
  struck,
  amount,
  memo,
  time,
  tick,
  avatar,
  accessibilityLabel,
  onPress,
  actions,
}: ChatBubbleProps) {
  const styles = useStyles()
  const { badge, color } = usePalette()
  const right = side === "right"
  const pillColor =
    tone === "error"
      ? badge.failed
      : tone === "request"
      ? badge.request
      : tone === "settled"
      ? color.good
      : color.textPrimary
  const body = (
    <>
      <View style={styles.pill}>
        <Text variant="fineMed" style={{ color: pillColor }}>
          {label}
        </Text>
        <Icon name={icon} size={size.badgeIcon} color={pillColor} />
      </View>
      <Text style={[type.bubble, styles.amount, struck && styles.struck]}>{amount}</Text>
      {memo && (
        <Text variant="body" tone="secondary" align={right ? "right" : "left"}>
          {memo}
        </Text>
      )}
      {!actions?.length && (
        <View style={styles.time}>
          <Text variant="fineMed" tone="secondary">
            {time}
          </Text>
          {tick === "proving" && <GradientSpinner size={size.hashIcon} />}
          {tick === "sent" && (
            <Icon name="check" size={size.hashIcon} color={color.textSecondary} />
          )}
          {tick === "mined" && (
            <Icon name={right ? "double-check" : "check"} size={size.hashIcon} color={color.good} />
          )}
        </View>
      )}
    </>
  )
  return (
    <View style={[styles.row, right && styles.rowRight]}>
      <Avatar name={avatar.name} size={size.chatAvatar} />
      <View style={[styles.bubble, right ? styles.bubbleRight : styles.bubbleLeft]}>
        {onPress ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
            onPress={onPress}
            style={({ pressed }) => [
              styles.body,
              right && styles.bodyRight,
              pressed && pressable.pressed,
            ]}
          >
            {body}
          </Pressable>
        ) : (
          <View
            accessible
            accessibilityLabel={accessibilityLabel}
            style={[styles.body, right && styles.bodyRight]}
          >
            {body}
          </View>
        )}
        {!!actions?.length && (
          <View style={styles.actions}>
            {actions.map((a, i) => (
              <View key={a.label} style={styles.action}>
                <Button
                  title={a.label}
                  buttonStyle={i === actions.length - 1 && !a.secondary ? "gradient" : "secondary"}
                  isDisabled={a.disabled}
                  busy={a.busy}
                  onPress={a.onPress}
                />
              </View>
            ))}
          </View>
        )}
      </View>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  row: { flexDirection: "row", alignItems: "flex-end", gap: space[4] },
  rowRight: { flexDirection: "row-reverse" },
  bubble: {
    minWidth: size.bubbleMin,
    maxWidth: size.bubbleMax,
    gap: space[12],
    padding: space[12],
    borderRadius: radius[16],
  },
  bubbleLeft: {
    borderBottomLeftRadius: 0,
    backgroundColor: color.control,
  },
  bubbleRight: {
    borderBottomRightRadius: 0,
    backgroundColor: color.tile,
  },
  body: { alignItems: "flex-start", gap: space[8] },
  bodyRight: { alignItems: "flex-end" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingHorizontal: space[8],
    paddingVertical: space[2],
    borderRadius: radius.full,
    backgroundColor: color.canvas,
  },
  amount: { color: color.textPrimary },
  struck: { textDecorationLine: "line-through" },
  time: { flexDirection: "row", alignItems: "center", gap: space[8] },
  actions: { flexDirection: "row", gap: space[8] },
  action: { flex: 1 },
}))
