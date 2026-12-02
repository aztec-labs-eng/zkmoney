import type { EngineDeposit, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import { Button, Card, GradientSpinner, space, Text } from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { addressParts } from "../../logic/receive/receive"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./DepositExit.copy"

/** A stuck deposit's recovery to the connected wallet, and its progress once sent. */
export function DepositExit({
  engine,
  deposit,
  wallet,
  onConnectWallet,
  onBack,
}: {
  engine: EngineClient
  deposit: EngineDeposit
  wallet?: string
  onConnectWallet(): void
  /** Back to wallet, where the card is a page's. */
  onBack?(): void
}) {
  const [asking, setAsking] = useState(false)
  const [failure, setFailure] = useState<EngineFailure>()
  const recover = async (from: string) => {
    setFailure(undefined)
    setAsking(true)
    const reply = await engine.requestSigned("recoverDeposit", { address: deposit.address, from })
    setAsking(false)
    if (!reply.ok) setFailure(reply.failure)
  }
  const offered = deposit.stage === "stuck" && deposit.exit
  return (
    <Card padding={space[24]} style={styles.card}>
      {failure && <FailureMessage failure={failure} reports={engine.reports} />}
      {offered && asking && (
        <View style={styles.hero}>
          <GradientSpinner />
          <Text tone="secondary" align="center">
            {copy.approve}
          </Text>
        </View>
      )}
      {deposit.stage === "recovering" && (
        <View style={styles.hero}>
          <GradientSpinner />
        </View>
      )}
      {offered && !asking && (
        <View style={styles.button}>
          {wallet ? (
            <Button
              buttonStyle="gradient"
              title={fill(copy.recoverTo, { address: shortAddress(wallet) })}
              onPress={() => void recover(wallet)}
            />
          ) : (
            <Button buttonStyle="gradient" title={copy.connect} onPress={onConnectWallet} />
          )}
        </View>
      )}
      {onBack && (
        <View style={styles.button}>
          <Button
            buttonStyle={offered ? "secondary" : undefined}
            title={copy.backToWallet}
            onPress={onBack}
          />
        </View>
      )}
    </Card>
  )
}

const shortAddress = (address: string) => {
  const { head, tail } = addressParts(address)
  return `${head}…${tail}`
}

const styles = StyleSheet.create({
  hero: { alignItems: "center", gap: space[8] },
  card: { gap: space[16] },
  button: { alignSelf: "stretch" },
})
