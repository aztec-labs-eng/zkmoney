import type { DepositToken, EngineFailure } from "@obsidion/mobile-engine/protocol"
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
  SearchField,
  Sheet,
  SheetHead,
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
import { copy } from "./AddFundsSheet.copy"

interface Props {
  engine: EngineClient
  /** Opens the deposit address page for the token. */
  onPick(token: DepositToken): void
  /** Absent while the build has no Connect wallet path. */
  onConnectWallet?(): void
  /** Absent while the account has no money yet, when Receive opens this sheet itself. */
  onBack?(): void
  onClose(): void
  /** The test network a test build takes deposits on, named where Ethereum would be. */
  testNetwork?: string
}

/** Add money: the network, and the token a deposit address on Ethereum takes. */
export function AddFundsSheet({
  engine,
  onPick,
  onConnectWallet,
  onBack,
  onClose,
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
  const shown = tokens && searchTokens(tokens, query)
  const test = network === "ethereum" ? testNetwork : undefined
  const name = test ?? copy.networks[network]
  return (
    <Sheet onClose={onClose}>
      <SheetHead title={copy.title} onBack={onBack} onClose={onClose} />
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
            <TextButton label={copy.switchToEthereum} onPress={() => setNetwork("ethereum")} />
          </View>
        </Notice>
      )}
    </Sheet>
  )
}

const styles = StyleSheet.create({
  group: { gap: space[8] },
  start: { alignSelf: "flex-start" },
  busy: { alignItems: "center", paddingVertical: space[24] },
})
