import type { EngineL1Wallet, WithdrawNetwork } from "@obsidion/mobile-engine/protocol"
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
import { useEngineReply } from "../../hooks/useEngineReply"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill, sentences } from "../../logic/fill/fill"
import { isEthAddress, shortAddress, l1WalletAt } from "../../logic/withdraw/withdraw"
import chainsCopy from "@obsidion/wallet-features/chains.copy"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./WithdrawScreen.copy"

interface Props {
  engine: EngineClient
  /** The wallets the account used, the most recent first. */
  l1Wallets: readonly EngineL1Wallet[]
  onBack(): void
  /** Opens the pay sheet to the address, on the network the funds land on: undefined is Ethereum. */
  onSend(address: string, network?: WithdrawNetwork): void
  /** Opens a saved wallet's page. */
  onL1Wallet(address: string): void
}

/** Send to a wallet address: the address a withdrawal pays, and the network it lands on. */
export function WithdrawScreen({ engine, l1Wallets, onBack, onSend, onL1Wallet }: Props) {
  const networks = useWithdrawNetworks(engine)
  const [network, setNetwork] = useState<WithdrawNetwork>()
  const [text, setText] = useState("")
  /** The text came from Paste, so it is checked at once. */
  const [pasted, setPasted] = useState(false)
  useEffect(() => {
    void engine.request("withdrawOpened", null)
  }, [engine])
  const address = text.trim()
  const {
    value: quote,
    failure,
    retry,
  } = useEngineReply(
    engine,
    "quoteWithdrawal",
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
  const unsupported = !!quote?.valid && !!quote.unsupported
  const recipientLabel = (!network && l1WalletAt(l1Wallets, address)?.name) || shortAddress(address)
  const walletLine = fill(copy.l1Wallet, { network: networkName(network) })

  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      {networks.length > 0 && (
        <NetworkPicker
          label={copy.network}
          change={copy.change}
          options={[
            { key: ETHEREUM, name: networkName() },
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
        label={copy.field}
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
      {!network && !text && l1Wallets.length > 0 && (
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
              accessibilityLabel={sentences(copy.send, recipientLabel, walletLine)}
              disabled={!quote?.valid || unsupported}
              onPress={() => onSend(address, network)}
              style={({ pressed }) => pressed && styles.pressed}
            >
              <Card padding={space[20]} style={styles.card}>
                <View style={styles.who}>
                  <Disc icon="wallet" tone="control" size={size.rowMark} />
                  <View>
                    <Text variant="label">{recipientLabel}</Text>
                    <Text variant="caption" tone="secondary">
                      {walletLine}
                    </Text>
                  </View>
                </View>
                <View style={styles.badge}>
                  <StatusBadge label={copy.private} tone="paid" icon="shield-check" />
                </View>
              </Card>
            </Pressable>
            {unsupported ? (
              <Notice
                compact
                icon="alert"
                tone="warn"
                title={fill(copy.etherfiUnsupported, { network: networkName(network) })}
              />
            ) : (
              firstTime && <Notice compact icon="alert" tone="warn" title={copy.firstTime} />
            )}
          </View>
          {failure && <FailureMessage failure={failure} reports={engine.reports} onRetry={retry} />}
          {quote?.valid && !unsupported && (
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
