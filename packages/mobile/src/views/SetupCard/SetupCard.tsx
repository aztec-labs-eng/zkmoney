import { useSyncExternalStore } from "react"
import { Share, StyleSheet, View } from "react-native"
import { Button, Card, RoundButton, space, Text } from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { onItsWay } from "../../logic/receive/receive"
import { copy as deposit } from "../DepositScreen/DepositScreen.copy"
import { ProgressStep } from "../ProgressStep/ProgressStep"
import { copy } from "./SetupCard.copy"

/**
 * Accounts' card while the account has no money yet: the account is made, and its first deposit is
 * left. Once a deposit is on its way, the card follows it in the deposit page's steps.
 */
export function SetupCard({
  engine,
  tag,
  onAddMoney,
  testNetwork,
  spoken,
}: {
  engine: EngineClient
  tag: string
  onAddMoney(): void
  /** The test network a test build takes deposits on, named where Ethereum would be. */
  testNetwork?: string
  /** VoiceOver reads each step as one line that ends with where it stands. */
  spoken?: boolean
}) {
  // Subscribing makes the page watch L1 for the account's deposits.
  const store = engine.store("deposits")
  const deposits = useSyncExternalStore(store.subscribe, store.get)
  const stage = onItsWay(deposits?.records)
  if (stage)
    return (
      <Card padding={space[16]} style={styles.card}>
        <Text variant="bodyBold">{copy.arriving}</Text>
        <View>
          <ProgressStep
            state="done"
            title={fill(deposit.steps.received, { network: testNetwork ?? deposit.ethereum })}
            spoken={spoken}
          />
          <ProgressStep
            state={stage === "added" ? "done" : "now"}
            title={stage === "added" ? deposit.steps.moved : deposit.steps.moving}
            spoken={spoken}
          />
          <ProgressStep
            state={stage === "added" ? "now" : "next"}
            title={deposit.steps.inWallet}
            last
            spoken={spoken}
          />
        </View>
      </Card>
    )
  return (
    <Card padding={space[16]} style={styles.card}>
      <View style={styles.head}>
        <Text variant="bodyBold" style={styles.grow}>
          {copy.setup.title}
        </Text>
        <Text variant="caption" tone="secondary">
          {copy.setup.progress}
        </Text>
      </View>
      <View>
        <ProgressStep state="done" title={copy.setup.created} line={`@${tag}`} spoken={spoken} />
        <ProgressStep
          state="now"
          title={copy.setup.add}
          line={fill(copy.setup.addLine, { tag })}
          last
          spoken={spoken}
        />
      </View>
      <Button title={copy.setup.addMoney} onPress={onAddMoney} />
    </Card>
  )
}

/** Accounts' card once the first money arrived: the @tag is the account's, to share. */
export function TagReadyCard({ tag, onDismiss }: { tag: string; onDismiss(): void }) {
  const onShare = async () => {
    try {
      await Share.share({ message: fill(copy.yours.message, { tag }) })
    } catch {
      // The sheet could not open: the @tag stays on the card to read out.
    }
  }
  return (
    <Card padding={space[16]} style={styles.card}>
      <View style={styles.head}>
        <Text variant="bodyBold" style={styles.grow}>
          {fill(copy.yours.title, { tag })}
        </Text>
        <RoundButton
          icon="close"
          label={copy.yours.dismiss}
          size={28}
          iconSize={14}
          onPress={onDismiss}
        />
      </View>
      <Text variant="caption" tone="secondary">
        {copy.yours.body}
      </Text>
      <Button icon="share-forward" title={copy.yours.share} onPress={() => void onShare()} />
    </Card>
  )
}

const styles = StyleSheet.create({
  card: { gap: space[12] },
  head: { flexDirection: "row", alignItems: "center", gap: space[8] },
  grow: { flex: 1 },
})
