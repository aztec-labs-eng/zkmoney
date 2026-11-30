import type { EngineFailure, EngineL1Wallet, WithdrawQuote } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useState } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import {
  Button,
  Card,
  Disc,
  Field,
  IconTile,
  Notice,
  opacity,
  ScreenHeader,
  size,
  space,
  StatusBadge,
  Text,
  TextButton,
} from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { isEthAddress, shortAddress, l1WalletAt } from "../../logic/withdraw/withdraw"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./WithdrawScreen.copy"

interface Props {
  engine: EngineClient
  /** The wallets the account used, the most recent first. */
  l1Wallets: readonly EngineL1Wallet[]
  onBack(): void
  /** Opens the pay sheet to the address. */
  onSend(address: string): void
  /** Opens a saved wallet's page. */
  onL1Wallet(address: string): void
}

/** Send to yourself: the Ethereum address a withdrawal pays. */
export function WithdrawScreen({ engine, l1Wallets, onBack, onSend, onL1Wallet }: Props) {
  const [text, setText] = useState("")
  /** The text came from Paste, so it is checked at once. */
  const [pasted, setPasted] = useState(false)
  const address = text.trim()
  const { quote, failure, retry } = useWithdrawQuote(
    engine,
    isEthAddress(address) ? address : undefined,
  )
  const valid = isEthAddress(address) && quote?.valid !== false
  // A typed address gets words only once it is as long as one, or holds what none holds.
  const invalid =
    !valid &&
    !!address &&
    (pasted || address.length >= 42 || !/^(0(x[0-9a-fA-F]*)?)?$/.test(address))
  // The warning shows unless the page confirms an earlier withdrawal there.
  const firstTime = !(quote?.valid && !quote.firstTime)

  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      <Field
        pill
        label={copy.field}
        placeholder={copy.placeholder}
        value={text}
        onChangeText={(typed) => {
          setText(typed)
          setPasted(false)
        }}
        autoCapitalize="none"
        error={invalid ? copy.invalid : undefined}
        trailing={
          text ? (
            <TextButton
              label={copy.clear}
              onPress={() => {
                setText("")
                setPasted(false)
              }}
            />
          ) : (
            <TextButton
              label={copy.paste}
              onPress={() =>
                void Clipboard.getStringAsync().then((pasted) => {
                  setText(pasted)
                  setPasted(true)
                })
              }
            />
          )
        }
      />
      {!text && l1Wallets.length > 0 && (
        <View style={styles.l1Wallets}>
          <Text variant="section" accessibilityRole="header">
            {copy.l1Wallets}
          </Text>
          <View style={styles.row}>
            {l1Wallets.map(({ address, name }) => (
              <IconTile
                key={address}
                icon="wallet"
                label={name ?? address}
                accessibilityLabel={name ?? shortAddress(address)}
                ellipsize={name ? "tail" : "middle"}
                onPress={() => onL1Wallet(address)}
              />
            ))}
          </View>
        </View>
      )}
      {valid && (
        <>
          <View style={styles.about}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={copy.send}
              disabled={!quote?.valid}
              onPress={() => onSend(address)}
              style={({ pressed }) => pressed && styles.pressed}
            >
              <Card padding={space[20]} style={styles.card}>
                <View style={styles.who}>
                  <Disc icon="wallet" tone="control" size={size.rowMark} />
                  <View>
                    <Text variant="label">
                      {l1WalletAt(l1Wallets, address)?.name ?? shortAddress(address)}
                    </Text>
                    <Text variant="caption" tone="secondary">
                      {copy.l1Wallet}
                    </Text>
                  </View>
                </View>
                <View style={styles.badge}>
                  <StatusBadge label={copy.private} tone="paid" icon="shield-check" />
                </View>
              </Card>
            </Pressable>
            {firstTime && <Notice compact icon="alert" tone="warn" title={copy.firstTime} />}
          </View>
          {failure && <FailureMessage failure={failure} reports={engine.reports} onRetry={retry} />}
          {quote?.valid && (
            <View style={styles.foot}>
              <Button title={copy.send} onPress={() => onSend(address)} />
            </View>
          )}
        </>
      )}
    </>
  )
}

/** The page's quote for a withdrawal to `address`, or its failure, once it replies for that address. */
export function useWithdrawQuote(
  engine: EngineClient,
  address: string | undefined,
): { quote?: WithdrawQuote; failure?: EngineFailure; retry(): void } {
  const [reply, setReply] = useState<{
    address: string
    quote?: WithdrawQuote
    failure?: EngineFailure
  }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!address) return
    let current = true
    void engine.request("quoteWithdrawal", { address }).then((r) => {
      if (current) setReply(r.ok ? { address, quote: r.value } : { address, failure: r.failure })
    })
    return () => {
      current = false
    }
  }, [engine, address, attempt])
  const mine = reply?.address === address ? reply : undefined
  return {
    quote: mine?.quote,
    failure: mine?.failure,
    retry: () => {
      setReply(undefined)
      setAttempt((n) => n + 1)
    },
  }
}

const styles = StyleSheet.create({
  // The design sets the list 8 points further from the field than the page's gap.
  l1Wallets: { gap: space[12], marginTop: space[8] },
  row: { flexDirection: "row", flexWrap: "wrap", gap: space[16] },
  about: { gap: space[12] },
  card: { gap: space[16] },
  who: { flexDirection: "row", alignItems: "center", gap: space[12] },
  badge: { alignSelf: "flex-start" },
  pressed: { opacity: opacity.pressed },
  // The button sits at the foot of the page, as the redesign's do.
  foot: { flexGrow: 1, justifyContent: "flex-end" },
})
