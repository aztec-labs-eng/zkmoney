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
  onSend(): void
  onRequest(): void
  onSignOut(): void
  footer?: ReactNode
}

/** The font scale past which two buttons no longer fit side by side. */
const LARGE_TEXT = 1.3

/** The signed-in account and its balance. */
export function HomeScreen({
  account,
  signingOut,
  failure,
  onSend,
  onRequest,
  onSignOut,
  footer,
}: Props) {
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

        {/* Side by side until the text is too large for half the width. */}
        <View style={fontScale > LARGE_TEXT ? styles.payStacked : styles.pay}>
          <View style={fontScale > LARGE_TEXT ? undefined : styles.payButton}>
            <Cta kind="gradient" label={copy.send} disabled={signingOut} onPress={onSend} />
          </View>
          <View style={fontScale > LARGE_TEXT ? undefined : styles.payButton}>
            <Cta
              kind="plain"
              label={copy.request}
              disabled={signingOut || !account.tag}
              onPress={onRequest}
            />
          </View>
        </View>
        {!account.tag && <Text style={styles.noTag}>{copy.noTag}</Text>}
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
  pay: { flexDirection: "row", gap: space[12] },
  payStacked: { gap: space[12] },
  payButton: { flex: 1 },
  noTag: { ...typography.body, color: color.textSecondary, paddingHorizontal: space[4] },
  actions: { gap: space[12] },
})
