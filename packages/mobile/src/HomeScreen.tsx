import type { EngineAccount, EngineFailure } from "@obsidion/mobile-engine/protocol"
import type { ReactNode } from "react"
import { ActivityIndicator, StyleSheet, Text, useWindowDimensions, View } from "react-native"
import { dollars } from "./amount"
import { copy } from "./HomeScreen.copy"
import { color, space, typography } from "./theme"
import { card, Cta, Failure, Message, Screen, shortAddress } from "./ui"

interface Props {
  account: EngineAccount
  signingOut: boolean
  /** Why the page could not be asked to sign out. */
  failure?: EngineFailure
  onSignOut(): void
  footer?: ReactNode
}

/** The signed-in account and its balance. */
export function HomeScreen({ account, signingOut, failure, onSignOut, footer }: Props) {
  const { fontScale } = useWindowDimensions()
  const { balance } = account
  const figure = balance && dollars(balance.atomic, balance.decimals)
  const incomplete = balance && !balance.complete
  return (
    <Screen spread>
      <View style={styles.top}>
        <View style={styles.header}>
          <Text style={styles.name} accessibilityRole="header">
            {account.tag ? `@${account.tag}` : copy.unnamed}
          </Text>
          <Text style={styles.address}>{shortAddress(account.address)}</Text>
        </View>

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
          {/* One height for the spinner and the figure, so the card keeps it when the figure arrives. */}
          <View style={[styles.figureBox, { minHeight: typography.hero.lineHeight * fontScale }]}>
            {figure ? (
              <Text style={styles.figure} adjustsFontSizeToFit numberOfLines={1}>
                {figure}
              </Text>
            ) : (
              <ActivityIndicator style={styles.figureLoading} color={color.textPrimary} />
            )}
          </View>
          {incomplete && (
            <View style={styles.incomplete}>
              <ActivityIndicator size="small" color={color.accentOrange} />
              <Text style={styles.incompleteLabel}>{copy.incomplete}</Text>
            </View>
          )}
        </View>
      </View>

      <View style={styles.actions}>
        {failure && (
          <Message>
            <Failure failure={failure} />
          </Message>
        )}
        <Cta kind="plain" label={copy.signOut} busy={signingOut} onPress={onSignOut} />
        {footer}
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({
  top: { gap: space[24] },
  header: { gap: space[4], paddingHorizontal: space[4] },
  name: { ...typography.titleMd, color: color.textPrimary },
  address: { ...typography.body, color: color.textMuted },
  balance: { ...card, paddingVertical: space[24], gap: space[8] },
  label: { ...typography.body, color: color.textSecondary },
  // No line height: a figure shrunk to fit would sit low in a line sized for the full one.
  figure: {
    fontSize: typography.hero.fontSize,
    fontWeight: typography.hero.fontWeight,
    color: color.textPrimary,
  },
  figureBox: { justifyContent: "center" },
  figureLoading: { alignSelf: "flex-start" },
  incomplete: { flexDirection: "row", alignItems: "center", gap: space[8] },
  incompleteLabel: { ...typography.body, color: color.textSecondary, flexShrink: 1 },
  actions: { gap: space[12] },
})
