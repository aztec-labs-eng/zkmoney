import type { DepositToken, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState } from "react"
import { ScrollView, StyleSheet, View } from "react-native"
import {
  ChainIcon,
  Chip,
  CoinIcon,
  GradientSpinner,
  GroupLabel,
  ListRow,
  Notice,
  SearchField,
  SheetHead,
  Text,
  TextButton,
  radius,
  size,
  space,
  usePalette,
} from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import type { Connected } from "../../logic/l1Wallet/walletConnect"
import { shortWallet } from "../../logic/l1Wallet/wallets"
import {
  CONNECT_WALLET,
  NETWORKS,
  OTHER_NETWORKS,
  searchTokens,
  type Network,
} from "../../logic/receive/receive"
import { copy as receiveCopy } from "../../logic/receive/receive.copy"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./AddFundsSheet.copy"

interface Props {
  engine: EngineClient
  /** Opens the deposit address page for the token. */
  onPick(token: DepositToken): void
  /** The wallet the app is connected to; its chip opens the picker to change it. */
  wallet?: Connected
  /** Absent while the build has no Connect wallet path. */
  onConnectWallet?(): void
  /** Absent while the account has no money yet, when Receive opens this sheet itself. */
  onBack?(): void
  onClose(): void
  /** The test network a test build takes deposits on, named where Ethereum would be. */
  testNetwork?: string
}

/** Add money, in the receive sheet: the network, and the token a deposit address on Ethereum takes. */
export function AddFundsSheet({
  engine,
  onPick,
  wallet,
  onConnectWallet,
  onBack,
  onClose,
  testNetwork,
}: Props) {
  const [tokens, setTokens] = useState<DepositToken[]>()
  const [failure, setFailure] = useState<EngineFailure>()
  const [attempt, setAttempt] = useState(0)
  const [network, setNetwork] = useState<Network>("ethereum")
  const [choosing, setChoosing] = useState(false)
  const [query, setQuery] = useState("")
  const [searching, setSearching] = useState(false)
  useEffect(() => {
    let current = true
    void engine.request("depositTokens", null).then((reply) => {
      if (!current) return
      if (reply.ok) setTokens(reply.value)
      else setFailure(reply.failure)
    })
    return () => {
      current = false
    }
  }, [engine, attempt])
  const { color } = usePalette()
  const shown = tokens && searchTokens(tokens, query)
  const test = network === "ethereum" ? testNetwork : undefined
  const name = test ?? copy.networks[network]
  const pickNetwork = (next: Network) => {
    setNetwork(next)
    setChoosing(false)
  }
  return (
    <>
      <SheetHead
        title={copy.title}
        onBack={onBack}
        onClose={onClose}
        action={
          CONNECT_WALLET &&
          onConnectWallet && (
            <Chip
              label={
                wallet ? `${wallet.name} · ${shortWallet(wallet.address)}` : copy.connectWallet
              }
              active={false}
              onPress={onConnectWallet}
            />
          )
        }
      />
      <View style={styles.group}>
        <GroupLabel>{copy.network}</GroupLabel>
        <ListRow leading={<ChainIcon chain={network} size={40} />} accessibilityLabel={name}>
          <Text variant="label" style={styles.grow}>
            {name}
          </Text>
          {OTHER_NETWORKS && (
            <TextButton
              label={copy.change}
              icon={choosing ? "chevron-up" : "chevron-down"}
              onPress={() => setChoosing((open) => !open)}
            />
          )}
        </ListRow>
        {choosing && (
          <ScrollView
            style={[styles.dropdown, { backgroundColor: color.tile }]}
            nestedScrollEnabled
          >
            {NETWORKS.filter((n) => n !== network).map((n) => (
              <ListRow
                key={n}
                size="large"
                leading={<ChainIcon chain={n} size={32} />}
                title={copy.networks[n]}
                onPress={() => pickNetwork(n)}
              />
            ))}
          </ScrollView>
        )}
      </View>
      {test && (
        <Notice
          icon="info"
          tone="warn"
          title={receiveCopy.testWarning.title}
          body={fill(receiveCopy.testWarning.body, { network: test })}
        />
      )}
      <SearchField
        value={query}
        onChangeText={setQuery}
        focused={searching}
        onFocusChange={setSearching}
        label={copy.search}
        placeholder={copy.search}
        clear={{ label: copy.clear, onPress: () => setQuery("") }}
        alone
      />
      <View style={styles.group}>
        {shown && (
          <GroupLabel>
            {fill(copy.tokens, { network: name, count: String(shown.length) })}
          </GroupLabel>
        )}
        {shown?.map((token) => (
          <ListRow
            key={token.address}
            leading={<CoinIcon symbol={token.symbol} chain={network} />}
            title={
              test
                ? fill(receiveCopy.testTokenTitle, { symbol: token.symbol })
                : `${token.name} ${token.symbol}`
            }
            subtitle={name}
            onPress={network === "ethereum" ? () => onPick(token) : undefined}
          />
        ))}
        {!tokens && !failure && (
          <View style={styles.busy}>
            <GradientSpinner />
          </View>
        )}
        {failure && (
          <FailureMessage
            failure={failure}
            reports={engine.reports}
            onRetry={() => {
              setFailure(undefined)
              setAttempt((n) => n + 1)
            }}
          />
        )}
      </View>
      {network !== "ethereum" && (
        <Notice icon="info" tone="warn" title={fill(copy.walletOnly, { network: name })}>
          <View style={styles.start}>
            <TextButton label={copy.switchToEthereum} onPress={() => pickNetwork("ethereum")} />
          </View>
        </Notice>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  group: { gap: space[8] },
  grow: { flex: 1 },
  // A cut-off last row shows the list scrolls.
  dropdown: { maxHeight: size.row * 3.5, borderRadius: radius[16], paddingHorizontal: space[8] },
  start: { alignSelf: "flex-start" },
  busy: { alignItems: "center", paddingVertical: space[24] },
})
