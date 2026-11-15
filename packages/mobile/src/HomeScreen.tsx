import type { EngineAccount } from "@obsidion/mobile-engine/protocol"
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native"
import { dollars } from "./amount"
import { copy } from "./HomeScreen.copy"
import { Icon, type IconName } from "./icons"
import { color, size, space, type } from "./theme"
import { pressable } from "./ui"

interface Props {
  account: EngineAccount
  onReceive(): void
  onSend(): void
}

/** The home page: the balance, and the quick actions the app has. */
export function HomeScreen({ account, onReceive, onSend }: Props) {
  const { balance } = account
  const figure = balance && dollars(balance.atomic, balance.decimals)
  const incomplete = balance && !balance.complete
  return (
    <>
      <View
        style={styles.balance}
        accessible
        accessibilityLabel={[
          copy.balance,
          figure ?? copy.balanceLoading,
          incomplete && copy.incomplete,
        ]
          .filter(Boolean)
          .join(", ")}
        accessibilityState={{ busy: !balance?.complete }}
      >
        <Text style={styles.label}>{copy.balance}</Text>
        {/* One height for the spinner and the figure, so the page keeps it when the figure arrives. */}
        <View style={styles.figureBox}>
          {figure ? (
            <Text style={styles.figure} adjustsFontSizeToFit numberOfLines={1}>
              {figure}
            </Text>
          ) : (
            <ActivityIndicator color={color.textPrimary} />
          )}
        </View>
        {incomplete && (
          <View style={styles.incomplete}>
            <ActivityIndicator size="small" color={color.textSecondary} />
            <Text style={styles.incompleteLabel}>{copy.incomplete}</Text>
          </View>
        )}
      </View>
      <View style={styles.actions}>
        <QuickAction icon="arrow-down" label={copy.receive} onPress={onReceive} />
        <QuickAction icon="send" label={copy.send} onPress={onSend} />
      </View>
    </>
  )
}

/** The design system's `QuickAction`: an icon tile and its caption. */
function QuickAction({ icon, label, onPress }: { icon: IconName; label: string; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.action, pressed && pressable.pressed]}
    >
      <View style={styles.tile}>
        <Icon name={icon} size={32} color={color.textSecondary} />
      </View>
      <Text style={styles.caption}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  balance: { gap: space[8], marginTop: space[16] },
  label: { ...type.label, color: color.textSecondary },
  figureBox: {
    minHeight: type.hero.lineHeight,
    justifyContent: "center",
    alignItems: "flex-start",
  },
  // No line height: a figure shrunk to fit would sit low in a line sized for the full one.
  figure: {
    fontFamily: type.hero.fontFamily,
    fontSize: type.hero.fontSize,
    color: color.textPrimary,
  },
  incomplete: { flexDirection: "row", alignItems: "center", gap: space[8] },
  incompleteLabel: { ...type.body, color: color.textSecondary, flexShrink: 1 },
  actions: { flexDirection: "row", gap: space[24] },
  action: { alignItems: "center", gap: space[8], width: size.tile },
  tile: {
    width: size.tile,
    height: size.tile,
    borderRadius: 15.69,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.06)",
    backgroundColor: color.glass,
    alignItems: "center",
    justifyContent: "center",
  },
  caption: { ...type.bodyMed, lineHeight: 17, color: color.textSecondary },
})
