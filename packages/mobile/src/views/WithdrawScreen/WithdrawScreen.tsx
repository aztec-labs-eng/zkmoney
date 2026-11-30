import type {
  EngineFailure,
  EngineWallet,
  WithdrawNetwork,
  WithdrawQuote,
  WithdrawTo,
} from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useState } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import {
  Button,
  Card,
  Disc,
  Field,
  IconTile,
  NetworkPicker,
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
import { fill } from "../../logic/fill/fill"
import { isEthAddress, shortAddress, walletAt } from "../../logic/withdraw/withdraw"
import chainsCopy from "@obsidion/wallet-features/chains.copy"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./WithdrawScreen.copy"

interface Props {
  engine: EngineClient
  /** Send to yourself offers the account's wallets; Send to an address, from Send, does not. */
  mode: "yourself" | "anyone"
  /** The wallets the account used, the most recent first. */
  wallets: readonly EngineWallet[]
  onBack(): void
  /** Opens the pay sheet to the address, on the network the funds land on: undefined is Ethereum. */
  onSend(address: string, network?: WithdrawNetwork): void
  /** Opens a saved wallet's page. */
  onWallet(address: string): void
}

/** Send to yourself, or to an address: the address a withdrawal pays, and the network it lands on. */
export function WithdrawScreen({ engine, mode, wallets, onBack, onSend, onWallet }: Props) {
  const words = mode === "yourself" ? copy.yourself : copy.anyone
  const networks = useWithdrawNetworks(engine)
  const [network, setNetwork] = useState<WithdrawNetwork>()
  const [text, setText] = useState("")
  /** The text came from Paste, so it is checked at once. */
  const [pasted, setPasted] = useState(false)
  const address = text.trim()
  const { quote, failure, retry } = useWithdrawQuote(
    engine,
    isEthAddress(address) ? { address, chainId: network?.chainId } : undefined,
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
      <ScreenHeader title={words.title} backLabel={copy.back} onBack={onBack} />
      {networks.length > 0 && (
        <NetworkPicker
          label={copy.network}
          change={copy.change}
          options={[
            { key: ETHEREUM, name: networkName(), line: fill(copy.arrives, { symbol: "DAI" }) },
            ...networks.map((n) => ({
              key: String(n.chainId),
              name: n.name,
              line: fill(copy.arrives, { symbol: n.symbol }),
            })),
          ]}
          current={network ? String(network.chainId) : ETHEREUM}
          onPick={(key) => setNetwork(networks.find((n) => String(n.chainId) === key))}
        />
      )}
      <Field
        pill
        label={copy.field}
        placeholder={words.placeholder}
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
      {/* A saved wallet is one on Ethereum. */}
      {mode === "yourself" && !network && !text && wallets.length > 0 && (
        <View style={styles.wallets}>
          <Text variant="section" accessibilityRole="header">
            {copy.wallets}
          </Text>
          <View style={styles.row}>
            {wallets.map(({ address, name }) => (
              <IconTile
                key={address}
                icon="wallet"
                label={name ?? address}
                accessibilityLabel={name ?? shortAddress(address)}
                ellipsize={name ? "tail" : "middle"}
                onPress={() => onWallet(address)}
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
              onPress={() => onSend(address, network)}
              style={({ pressed }) => pressed && styles.pressed}
            >
              <Card padding={space[20]} style={styles.card}>
                <View style={styles.who}>
                  <Disc icon="wallet" tone="control" size={size.rowMark} />
                  <View>
                    <Text variant="label">
                      {walletAt(wallets, address)?.name ?? shortAddress(address)}
                    </Text>
                    <Text variant="caption" tone="secondary">
                      {fill(copy.wallet, { network: networkName(network) })}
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
              <Button title={copy.send} onPress={() => onSend(address, network)} />
            </View>
          )}
        </>
      )}
    </>
  )
}

const NO_NETWORKS: readonly WithdrawNetwork[] = []
/** The picker's key for Ethereum, which no chain ID takes. */
const ETHEREUM = "ethereum"

/** A network's name: Ethereum's when there is none. */
export const networkName = (network?: WithdrawNetwork) => network?.name ?? chainsCopy.ethereum

/** The chains beside Ethereum the account's withdrawals land on. A failed read leaves Ethereum alone. */
function useWithdrawNetworks(engine: EngineClient) {
  const [networks, setNetworks] = useState(NO_NETWORKS)
  useEffect(() => {
    let current = true
    void engine.request("withdrawNetworks", null).then((r) => {
      if (current && r.ok) setNetworks(r.value)
    })
    return () => {
      current = false
    }
  }, [engine])
  return networks
}

/** How long typing rests before an amount is priced. */
const PRICE_PAUSE_MS = 400

/**
 * The page's quote for a withdrawal `to`, or its failure, once it replies for that ask. Another
 * chain's is priced for its amount, once typing rests.
 */
export function useWithdrawQuote(
  engine: EngineClient,
  to: (WithdrawTo & { amount?: string }) | undefined,
): { quote?: WithdrawQuote; failure?: EngineFailure; retry(): void } {
  const key = to && JSON.stringify(to)
  const [reply, setReply] = useState<{
    key: string
    quote?: WithdrawQuote
    failure?: EngineFailure
  }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!key) return
    let current = true
    const asked = JSON.parse(key) as WithdrawTo & { amount?: string }
    const timer = setTimeout(
      () =>
        void engine.request("quoteWithdrawal", asked).then((r) => {
          if (current) setReply(r.ok ? { key, quote: r.value } : { key, failure: r.failure })
        }),
      asked.amount ? PRICE_PAUSE_MS : 0,
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [engine, key, attempt])
  const mine = reply?.key === key ? reply : undefined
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
  wallets: { gap: space[12], marginTop: space[8] },
  row: { flexDirection: "row", flexWrap: "wrap", gap: space[16] },
  about: { gap: space[12] },
  card: { gap: space[16] },
  who: { flexDirection: "row", alignItems: "center", gap: space[12] },
  badge: { alignSelf: "flex-start" },
  pressed: { opacity: opacity.pressed },
  // The button sits at the foot of the page, as the redesign's do.
  foot: { flexGrow: 1, justifyContent: "flex-end" },
})
