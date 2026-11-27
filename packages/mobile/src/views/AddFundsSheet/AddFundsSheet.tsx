import type { DepositToken, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState } from "react"
import { StyleSheet, View } from "react-native"
import {
  Chip,
  Disc,
  GradientSpinner,
  GroupLabel,
  ListRow,
  Sheet,
  SheetHead,
  space,
} from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { CONNECT_WALLET } from "../../logic/receive/receive"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./AddFundsSheet.copy"

interface Props {
  engine: EngineClient
  /** Opens the deposit address page for the token. */
  onPick(token: DepositToken): void
  /** Absent while the build has no Connect wallet path. */
  onConnectWallet?(): void
  onBack(): void
  onClose(): void
}

/** Add funds: the network, Ethereum alone, and the token a deposit address takes. */
export function AddFundsSheet({ engine, onPick, onConnectWallet, onBack, onClose }: Props) {
  const [tokens, setTokens] = useState<DepositToken[]>()
  const [failure, setFailure] = useState<EngineFailure>()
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
  }, [engine])
  // ponytail: no token search: the list holds a few tokens. Add it when the list outgrows a sheet.
  return (
    <Sheet onClose={onClose}>
      <SheetHead title={copy.title} onBack={onBack} onClose={onClose} />
      {CONNECT_WALLET && onConnectWallet && (
        <Chip label={copy.connectWallet} active={false} onPress={onConnectWallet} />
      )}
      <View style={styles.group}>
        <GroupLabel>{copy.network}</GroupLabel>
        <ListRow leading={<Disc letter="E" tone="control" size={40} />} title={copy.ethereum} />
      </View>
      <View style={styles.group}>
        {tokens && <GroupLabel>{fill(copy.tokens, { count: String(tokens.length) })}</GroupLabel>}
        {tokens?.map((token) => (
          <ListRow
            key={token.address}
            leading={<Disc letter={token.symbol.slice(0, 1)} tone="control" size={40} />}
            title={token.symbol}
            subtitle={copy.ethereum}
            onPress={() => onPick(token)}
          />
        ))}
        {!tokens && !failure && (
          <View style={styles.busy}>
            <GradientSpinner />
          </View>
        )}
        {failure && <FailureMessage failure={failure} />}
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  group: { gap: space[8] },
  busy: { alignItems: "center", paddingVertical: space[24] },
})
