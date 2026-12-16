import type {
  DepositToken,
  EngineFailure,
  EngineInvestLine,
} from "@obsidion/mobile-engine/protocol"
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
  ScreenHeader,
  SearchField,
  Text,
  TextButton,
  radius,
  size,
  space,
  usePalette,
} from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import {
  CONNECT_WALLET,
  NETWORKS,
  OTHER_NETWORKS,
  searchTokens,
  type Network,
} from "../../logic/receive/receive"
import { copy as receiveCopy } from "../../logic/receive/receive.copy"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./AddFundsScreen.copy"

interface Props {
  engine: EngineClient
  /** Opens the deposit address page for the token. */
  onPick(token: DepositToken): void
  /** The investing assets Add money lists on Ethereum, each deposited through its Invest page. */
  invest: EngineInvestLine[]
  /** Opens the Invest deposit page for the asset. */
  onInvest(line: EngineInvestLine): void
  /** Absent while the build has no Connect wallet path. */
  onConnectWallet?(): void
  onBack(): void
  /** The test network a test build takes deposits on, named where Ethereum would be. */
  testNetwork?: string
}

/**
 * Add money's page: the network, and the token a deposit address on Ethereum takes. An investing
 * asset's row opens its Invest deposit page instead.
 */
export function AddFundsScreen({
  engine,
  onPick,
  invest,
  onInvest,
  onConnectWallet,
  onBack,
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
  const test = network === "ethereum" ? testNetwork : undefined
  const name = test ?? copy.networks[network]
  const shown =
    tokens &&
    searchTokens(
      [
        ...tokens.map((token) => ({
          key: token.address,
          symbol: token.symbol,
          name: token.name,
          pick: () => onPick(token),
        })),
        // No other network takes a deposit into Invest. The row names no destination: the
        // deposit page says where the funds land.
        ...(network === "ethereum" ? invest : []).map((line) => ({
          key: line.id,
          symbol: line.symbol,
          name: line.words?.name ?? line.symbol,
          pick: () => onInvest(line),
        })),
      ],
      query,
    )
  const pickNetwork = (next: Network) => {
    setNetwork(next)
    setChoosing(false)
  }
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      {CONNECT_WALLET && onConnectWallet && (
        <Chip label={copy.connectWallet} active={false} onPress={onConnectWallet} />
      )}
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
      {/* The field grows to fill its column, and a page's body stretches to the screen. */}
      <View>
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
      </View>
      <View style={styles.group}>
        {shown && (
          <GroupLabel>
            {fill(copy.tokens, { network: name, count: String(shown.length) })}
          </GroupLabel>
        )}
        {shown?.map((row) => (
          <ListRow
            key={row.key}
            leading={<CoinIcon symbol={row.symbol} chain={network} />}
            title={
              test
                ? fill(receiveCopy.testTokenTitle, { symbol: row.symbol })
                : `${row.name} ${row.symbol}`
            }
            subtitle={name}
            onPress={network === "ethereum" ? row.pick : undefined}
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
