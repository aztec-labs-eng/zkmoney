import { Pressable, StyleSheet, View } from "react-native"
import { Menu, type MenuAction } from "./Menu"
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
  backLabel: string
  onBack(): void
  /** What VoiceOver and TalkBack call the ⋯ button that opens the actions. */
  actionsLabel: string
  /** The menu's pencil, which the title also opens. */
  rename?: Action
  /** The menu's trash, in the system's red. */
  remove?: Action
}

/** A contact page's head: back, who they are, and a ⋯ that opens the actions on a saved contact. */
export function ChatHeader({
  title,
  subtitle,
  backLabel,
  onBack,
  actionsLabel,
  rename,
  remove,
}: ChatHeaderProps) {
  const actions: MenuAction[] = []
  if (rename) actions.push({ icon: "pencil", ...rename })
  if (remove) actions.push({ icon: "trash", destructive: true, ...remove })
  return (
    <View style={styles.head}>
      <RoundButton icon="chevron-left" label={backLabel} onPress={onBack} glass />
      <View style={styles.who}>
        <Pressable
          accessibilityRole={rename ? "button" : "header"}
          accessibilityLabel={rename?.label}
          disabled={!rename}
          onPress={rename?.onPress}
          style={({ pressed }) => pressed && pressable.pressed}
        >
          <Text variant="page" align="center">
            {title}
          </Text>
        </Pressable>
        <Text variant="captionMed" tone="secondary" align="center">
          {subtitle}
        </Text>
      </View>
      {actions.length > 0 ? (
        <Menu label={actionsLabel} actions={actions} glass>
          <RoundButton icon="more" label={actionsLabel} onGlass />
        </Menu>
      ) : (
        <View style={styles.end} />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: space[12] },
  who: { flex: 1, alignItems: "center" },
  end: { width: size.glassCircle },
})
