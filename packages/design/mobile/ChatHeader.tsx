import { Pressable, StyleSheet, View } from "react-native"
import { Avatar } from "./Avatar"
import { pressable } from "./pressable"
import { RoundButton } from "./RoundButton"
import { Text } from "./Text"
import { size, space } from "./tokens"

interface Action {
  label: string
  onPress(): void
}

export interface ChatHeaderProps {
  title: string
  subtitle: string
  avatar: { name: string; colorKey?: string }
  backLabel: string
  onBack(): void
  /** A saved contact's: the pencil, which the title also opens. */
  rename?: Action
  /** A saved contact's: the trash. */
  remove?: Action
}

/** A contact page's head: back, who they are, the actions on a saved contact, and their avatar. */
export function ChatHeader({
  title,
  subtitle,
  avatar,
  backLabel,
  onBack,
  rename,
  remove,
}: ChatHeaderProps) {
  return (
    <View style={styles.head}>
      <RoundButton icon="arrow-left" iconSize={18} label={backLabel} onPress={onBack} />
      <View style={styles.who}>
        <Pressable
          accessibilityRole={rename ? "button" : "header"}
          accessibilityLabel={rename?.label}
          disabled={!rename}
          onPress={rename?.onPress}
          style={({ pressed }) => pressed && pressable.pressed}
        >
          <Text variant="cta" align="center">
            {title}
          </Text>
        </Pressable>
        <Text variant="captionMed" tone="secondary" align="center">
          {subtitle}
        </Text>
      </View>
      <View style={styles.end}>
        {rename && (
          <RoundButton
            size={size.chatAction}
            icon="pencil"
            iconSize={size.chatActionIcon}
            label={rename.label}
            onPress={rename.onPress}
          />
        )}
        {remove && (
          <RoundButton
            size={size.chatAction}
            icon="trash"
            iconSize={size.chatActionIcon}
            label={remove.label}
            onPress={remove.onPress}
          />
        )}
        <Avatar name={avatar.name} colorKey={avatar.colorKey} size={size.chatAvatar} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: space[12] },
  who: { flex: 1, alignItems: "center" },
  end: { flexDirection: "row", alignItems: "center", gap: space[8] },
})
