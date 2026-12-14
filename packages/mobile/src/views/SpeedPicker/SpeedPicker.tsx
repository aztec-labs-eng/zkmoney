import { etaLabel, type WithdrawalSpeed } from "@obsidion/wallet-features/withdraw/withdrawalSpeed"
import speedCopy from "@obsidion/wallet-features/withdraw/WithdrawalSpeedPicker.copy"
import cardsCopy from "@obsidion/wallet-features/withdraw/WithdrawFlow/SpeedCards/SpeedCards.copy"
import { Pressable, View } from "react-native"
import { GroupLabel, opacity, radius, space, Text, themedStyles } from "@obsidion/mobile-ds"
import { feeDollars } from "../../logic/amount/amount"
import { fill, sentences } from "../../logic/fill/fill"
import type { WithdrawSpeedState } from "../../logic/withdraw/withdraw"
import { copy } from "./SpeedPicker.copy"

interface SpeedCardItem {
  id: WithdrawalSpeed
  title: string
  /** First detail line: the ETA, or a loading / unavailable label. */
  eta?: string
  /** Second detail line: the tip or "once confirmed". */
  detail?: string
  /** Why Fast cannot be picked, under the tip. */
  note?: string
  disabled: boolean
}

/**
 * Fast and Standard as two side-by-side radio cards, Fast first, matching the web wallet's
 * SpeedCards. Both render in every state so the sheet keeps its height while the offer loads.
 */
export function SpeedPicker({
  speed,
  decimals,
  onPick,
}: {
  speed: WithdrawSpeedState
  /** Token decimals for formatting the prover tip. */
  decimals: number
  onPick(speed: WithdrawalSpeed): void
}) {
  const styles = useStyles()
  const { loading, selected, settled, blocked, standardEtaSeconds, faster } = speed
  const standardEta = standardEtaSeconds !== undefined ? etaLabel(standardEtaSeconds) : undefined
  let cards: readonly SpeedCardItem[]
  if (loading) {
    cards = [
      { id: "faster", title: cardsCopy.fast, eta: speedCopy.checking, disabled: true },
      {
        id: "standard",
        title: cardsCopy.standard,
        eta: standardEta ?? speedCopy.checking,
        detail: standardEta ? cardsCopy.onceConfirmed : undefined,
        disabled: true,
      },
    ]
  } else if (!faster) {
    cards = [
      { id: "faster", title: cardsCopy.fast, eta: cardsCopy.unavailable, disabled: true },
      {
        id: "standard",
        title: cardsCopy.standard,
        eta: standardEta,
        detail: standardEta ? cardsCopy.onceConfirmed : undefined,
        disabled: false,
      },
    ]
  } else {
    cards = [
      {
        id: "faster",
        title: cardsCopy.fast,
        eta: etaLabel(faster.etaSeconds),
        detail: settled
          ? undefined
          : fill(cardsCopy.tip, { tip: feeDollars(faster.proverTip, decimals) }),
        note: blocked ? copy.balanceBlocked : undefined,
        disabled: settled || blocked,
      },
      {
        id: "standard",
        title: cardsCopy.standard,
        eta: standardEta,
        detail: standardEta ? cardsCopy.onceConfirmed : undefined,
        disabled: settled,
      },
    ]
  }

  return (
    <View style={styles.section}>
      <GroupLabel>{cardsCopy.label}</GroupLabel>
      <View
        style={styles.cards}
        accessibilityRole="radiogroup"
        accessibilityLabel={cardsCopy.label}
      >
        {cards.map((card) => {
          const checked = card.id === selected
          return (
            <Pressable
              key={card.id}
              accessibilityRole="radio"
              accessibilityState={{ checked, disabled: card.disabled }}
              accessibilityLabel={sentences(card.title, card.eta, card.detail, card.note)}
              disabled={card.disabled}
              onPress={card.disabled ? undefined : () => onPick(card.id)}
              style={({ pressed }) => [
                styles.card,
                checked && styles.selected,
                card.disabled && !checked && styles.disabled,
                pressed && !card.disabled && styles.pressed,
              ]}
            >
              <View style={styles.text}>
                <Text variant="label">{card.title}</Text>
                <Text variant="caption" tone="secondary">
                  {card.eta ?? "\u00a0"}
                </Text>
                <Text variant="caption" tone="secondary">
                  {card.detail ?? "\u00a0"}
                </Text>
                {card.note && (
                  <Text variant="fine" tone="secondary">
                    {card.note}
                  </Text>
                )}
              </View>
              <View style={[styles.radio, checked && styles.radioChecked]}>
                {checked && <View style={styles.dot} />}
              </View>
            </Pressable>
          )
        })}
      </View>
      {faster && settled && (
        <Text variant="fine" tone="secondary">
          {speedCopy.settledNote}
        </Text>
      )}
    </View>
  )
}

/** The radio circle's outer and inner diameters. */
const RADIO = 18
const DOT = 6

const useStyles = themedStyles(({ color }) => ({
  section: { gap: space[8] },
  cards: { flexDirection: "row", gap: space[8] },
  card: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    padding: space[12],
    borderRadius: radius[12],
    borderWidth: 1.5,
    borderColor: "transparent",
    backgroundColor: color.tile,
  },
  selected: { borderColor: color.action },
  disabled: { opacity: opacity.off },
  pressed: { opacity: opacity.pressed },
  text: { flex: 1, gap: space[2] },
  radio: {
    width: RADIO,
    height: RADIO,
    borderRadius: radius.full,
    borderWidth: 1.5,
    borderColor: color.textMuted,
    alignItems: "center",
    justifyContent: "center",
  },
  radioChecked: { borderColor: color.action, backgroundColor: color.action },
  dot: {
    width: DOT,
    height: DOT,
    borderRadius: radius.full,
    backgroundColor: color.white,
  },
}))
