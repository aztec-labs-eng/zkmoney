import { selectSpeedCards } from "@obsidion/wallet-features/withdraw/speedCards"
import type { WithdrawalSpeedView } from "@obsidion/wallet-features/withdraw/speedChoice"
import type { WithdrawalSpeed } from "@obsidion/wallet-features/withdraw/withdrawalSpeed"
import speedCopy from "@obsidion/wallet-features/withdraw/WithdrawalSpeedPicker.copy"
import { StyleSheet, View } from "react-native"
import { ChoiceCard, GroupLabel, space, Text } from "@obsidion/mobile-ds"
import { feeDollars } from "../../logic/amount/amount"
import { sentences } from "../../logic/fill/fill"

/**
 * Fast and Standard as two radio cards on one line, Fast first, laid out like the network and coin
 * cards above them. Both render in every state so the sheet keeps its height while the offer loads.
 */
export function SpeedPicker({
  speed,
  decimals,
  onPick,
}: {
  speed: WithdrawalSpeedView
  /** Token decimals for formatting the prover tip. */
  decimals: number
  onPick(speed: WithdrawalSpeed): void
}) {
  const { loading, selected, settled, blocked, standardEtaSeconds, faster } = speed
  const view = selectSpeedCards({
    loading,
    selected,
    settled,
    blocked: blocked ? speedCopy.amountBlocked : undefined,
    standardEtaSeconds,
    fasterEtaSeconds: faster?.etaSeconds,
    tipLabel: faster ? feeDollars(faster.proverTip.toString(), decimals) : undefined,
  })

  return (
    <View style={styles.section}>
      <GroupLabel>{view.label}</GroupLabel>
      <View
        style={styles.cards}
        accessibilityRole="radiogroup"
        accessibilityLabel={view.label}
        accessibilityState={{ busy: loading }}
      >
        {view.cards.map((card) => (
          <ChoiceCard
            key={card.id}
            title={card.title}
            checked={card.id === view.selected}
            disabled={card.disabled}
            busy={loading}
            label={
              card.id === "standard"
                ? sentences(card.title, card.spokenEta ?? card.eta)
                : sentences(card.title, card.eta, card.detail, card.note)
            }
            onPress={() => onPick(card.id)}
          >
            <Text variant="caption" tone="secondary">
              {card.eta ?? "\u00a0"}
            </Text>
            <Text variant="caption" tone="secondary">
              {card.detail ?? "\u00a0"}
            </Text>
          </ChoiceCard>
        ))}
      </View>
      {view.settledNote && (
        <Text variant="fine" tone="secondary">
          {view.settledNote}
        </Text>
      )}
      {view.blockedNote && (
        <Text variant="fine" tone="secondary">
          {view.blockedNote}
        </Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  section: { gap: space[8] },
  cards: { flexDirection: "row", gap: space[8] },
})
