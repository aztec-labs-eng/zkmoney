import withdrawCopy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"
import { GAS_CHIPS, GAS_UNIT } from "@obsidion/wallet-features/withdraw/gasShare"
import { StyleSheet, View } from "react-native"
import {
  Chip,
  ChipRow,
  CoinIcon,
  GroupLabel,
  ListRow,
  space,
  StatusBadge,
  Text,
} from "@obsidion/mobile-ds"
import { fill, sentences } from "../../logic/fill/fill"

const copy = withdrawCopy.gas

/**
 * ETH for network fees on top of a withdrawal to an Ethereum address, as the web's gas step offers
 * it: one row that names the address the ETH goes to, and under it the amount chips, None and a few
 * dollars of DAI that land as ETH. It shows no chips when only None fits.
 */
export function GasPicker({
  name,
  hasEth,
  gas,
  fits,
  lands,
  onPick,
}: {
  /** The address as the sheet names it. */
  name: string
  /** The address already holds ETH. */
  hasEth: boolean
  /** The share picked, in DAI base units. */
  gas: bigint
  /** Whether a share fits beside the amount; the chips leave out one that doesn't. */
  fits(gas: bigint): boolean
  /** What else arrives, `…` while it is priced: `24.87 USDC`. */
  lands?: { received: string; coin: string }
  onPick(gas: bigint): void
}) {
  const shown = (value: bigint) => fill(copy.chip, { amount: String(value / GAS_UNIT) })
  const choice = gas === 0n ? copy.none : fill(copy.with, { gas: shown(gas) })
  const to = fill(copy.subtitle, { name })
  const choices = GAS_CHIPS.filter((value) => value === 0n || fits(value))
  return (
    <View style={styles.section}>
      <View style={styles.head}>
        <GroupLabel>{copy.label}</GroupLabel>
        <StatusBadge label={hasEth ? copy.hasEth : copy.noEth} tone="cancelled" />
      </View>
      <ListRow leading={<CoinIcon symbol="ETH" size={DISC} />}>
        <View style={styles.words} accessible accessibilityLabel={sentences(choice, to)}>
          <Text variant="label">{choice}</Text>
          <Text variant="caption" tone="secondary">
            {to}
          </Text>
        </View>
      </ListRow>
      {choices.length > 1 && (
        <ChipRow>
          {choices.map((value) => (
            <Chip
              key={String(value)}
              label={value === 0n ? copy.none : shown(value)}
              active={value === gas}
              onPress={() => onPick(value)}
            />
          ))}
        </ChipRow>
      )}
      {lands && (
        <Text variant="fine" tone="secondary">
          {gas === 0n ? fill(copy.noShare, lands) : fill(copy.share, { gas: shown(gas), ...lands })}
        </Text>
      )}
    </View>
  )
}

/** The ETH mark, as the vault picker sizes its mark. */
const DISC = 40

const styles = StyleSheet.create({
  section: { gap: space[8] },
  head: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[8],
  },
  words: { flex: 1, gap: space[2] },
})
