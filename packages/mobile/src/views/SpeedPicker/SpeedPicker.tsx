import { etaLabel, type WithdrawalSpeed } from "@obsidion/wallet-features/withdraw/withdrawalSpeed"
import speedCopy from "@obsidion/wallet-features/withdraw/WithdrawalSpeedPicker.copy"
import cardsCopy from "@obsidion/wallet-features/withdraw/WithdrawFlow/SpeedCards/SpeedCards.copy"
import { Pressable, useWindowDimensions, View } from "react-native"
import { GroupLabel, opacity, radius, size, space, Text, themedStyles } from "@obsidion/mobile-ds"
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
  /** Spoken summary for VoiceOver and TalkBack. */
  spoken: string
  disabled: boolean
}

/** Width at or below which cards stack vertically, matching web SpeedCards' 420px breakpoint. */
const STACK_WIDTH = 420

/**
 * Fast and Standard as two radio cards, Fast first, matching the web wallet's SpeedCards. Both
 * render in every state so the sheet keeps its height while the offer loads, stacking vertically on
 * narrow portrait phones.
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
  const stacked = useWindowDimensions().width <= STACK_WIDTH
  const { loading, selected, settled, blocked, standardEtaSeconds, faster } = speed
  const standardEta = standardEtaSeconds !== undefined ? etaLabel(standardEtaSeconds) : undefined
  const standardSpoken = standardEta ? fill(speedCopy.eta, { eta: standardEta }) : undefined
  let cards: readonly SpeedCardItem[]
  if (loading) {
    cards = [
      {
        id: "faster",
        title: cardsCopy.fast,
        eta: speedCopy.checking,
        spoken: sentences(cardsCopy.fast, speedCopy.checking),
        disabled: true,
      },
      {
        id: "standard",
        title: cardsCopy.standard,
        eta: standardEta ?? speedCopy.checking,
        detail: standardEta ? cardsCopy.onceConfirmed : undefined,
        spoken: sentences(cardsCopy.standard, standardSpoken ?? speedCopy.checking),
        disabled: true,
      },
    ]
  } else if (!faster) {
    cards = [
      {
        id: "faster",
        title: cardsCopy.fast,
        eta: cardsCopy.unavailable,
        spoken: sentences(cardsCopy.fast, cardsCopy.unavailable),
        disabled: true,
      },
      {
        id: "standard",
        title: cardsCopy.standard,
        eta: standardEta,
        detail: standardEta ? cardsCopy.onceConfirmed : undefined,
        spoken: sentences(cardsCopy.standard, standardSpoken),
        disabled: false,
      },
    ]
  } else {
    const fastEta = etaLabel(faster.etaSeconds)
    const fastTip = settled
      ? undefined
      : fill(cardsCopy.tip, { tip: feeDollars(faster.proverTip, decimals) })
    cards = [
      {
        id: "faster",
        title: cardsCopy.fast,
        eta: fastEta,
        detail: fastTip,
        spoken: sentences(
          cardsCopy.fast,
          fastEta,
          fastTip,
          blocked ? copy.balanceBlocked : undefined,
        ),
        disabled: settled || blocked,
      },
      {
        id: "standard",
        title: cardsCopy.standard,
        eta: standardEta,
        detail: standardEta ? cardsCopy.onceConfirmed : undefined,
        spoken: sentences(cardsCopy.standard, standardSpoken),
        disabled: settled,
      },
    ]
  }

  return (
    <View style={styles.section}>
      <GroupLabel>{cardsCopy.label}</GroupLabel>
      <View
        style={[styles.cards, stacked && styles.stacked]}
        accessibilityRole="radiogroup"
        accessibilityLabel={cardsCopy.label}
        accessibilityState={{ busy: loading }}
      >
        {cards.map((card) => {
          const checked = card.id === selected
          return (
            <Pressable
              key={card.id}
              accessibilityRole="radio"
              accessibilityState={{ checked, disabled: card.disabled, busy: loading }}
              accessibilityLabel={card.spoken}
              disabled={card.disabled}
              onPress={card.disabled ? undefined : () => onPick(card.id)}
              style={({ pressed }) => [
                styles.card,
                !stacked && styles.sideBySide,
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
                {(card.detail || !stacked) && (
                  <Text variant="caption" tone="secondary">
                    {card.detail ?? "\u00a0"}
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
      {faster && blocked && (
        <Text variant="fine" tone="secondary">
          {copy.balanceBlocked}
        </Text>
      )}
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  section: { gap: space[8] },
  cards: { flexDirection: "row", gap: space[8] },
  stacked: { flexDirection: "column" },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    padding: space[12],
    borderRadius: radius[12],
    borderWidth: 1.5,
    borderColor: color.tile,
    backgroundColor: color.tile,
  },
  sideBySide: { flex: 1 },
  selected: { borderColor: color.action },
  disabled: { opacity: opacity.off },
  pressed: { opacity: opacity.pressed },
  text: { flex: 1, gap: space[2] },
  radio: {
    width: size.radio,
    height: size.radio,
    borderRadius: radius.full,
    borderWidth: 1.5,
    borderColor: color.textMuted,
    alignItems: "center",
    justifyContent: "center",
  },
  radioChecked: { borderColor: color.action, backgroundColor: color.action },
  dot: {
    width: size.dot,
    height: size.dot,
    borderRadius: radius.full,
    backgroundColor: color.white,
  },
}))
