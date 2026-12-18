import type {
  DepositToken,
  EngineFailure,
  EngineInvestLine,
} from "@obsidion/mobile-engine/protocol"
import { useEffect, useState } from "react"
import { StyleSheet, View } from "react-native"
import {
  Chip,
  CoinIcon,
  GradientSpinner,
  GroupLabel,
  ListRow,
  NetworkPicker,
  Notice,
  ScreenHeader,
  SearchField,
  TextButton,
  space,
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
  /** The investing assets. Ethereum lists each with a `coin`, which its Invest page deposits. */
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
        // ponytail: Invest's coins follow Wallet's, as the web's `orderAddMoneyTokens` lists ETH
        // after USDC, USDT and DAI. A Wallet coin outside those needs the engine to order the
        // whole list, since `orderAddMoneyTokens` runs in the page only.
        ...(network === "ethereum" ? invest : []).flatMap((line) =>
          line.coin ? [{ key: line.id, ...line.coin, pick: () => onInvest(line) }] : [],
        ),
      ],
      query,
    )
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      {CONNECT_WALLET && onConnectWallet && (
        <Chip label={copy.connectWallet} active={false} onPress={onConnectWallet} />
      )}
      <NetworkPicker
        label={copy.network}
        change={copy.change}
        options={(OTHER_NETWORKS ? NETWORKS : [network]).map((n) => ({
          key: n,
          name: n === network ? name : copy.networks[n],
          chain: n,
        }))}
        current={network}
        onPick={(n) => setNetwork(n as Network)}
      />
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
            <TextButton label={copy.switchToEthereum} onPress={() => setNetwork("ethereum")} />
          </View>
        </Notice>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  group: { gap: space[8] },
  start: { alignSelf: "flex-start" },
  busy: { alignItems: "center", paddingVertical: space[24] },
})
