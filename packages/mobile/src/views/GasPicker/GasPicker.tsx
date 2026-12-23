import withdrawCopy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"
import { GAS_CHIPS, GAS_UNIT } from "@obsidion/wallet-features/withdraw/gasShare"
import { StyleSheet, View } from "react-native"
import {
  CoinIcon,
  Disc,
  GroupLabel,
  ListRow,
  Menu,
  space,
  StatusBadge,
  Text,
} from "@obsidion/mobile-ds"
import { fill, sentences } from "../../logic/fill/fill"

const copy = withdrawCopy.gas

/**
 * ETH for network fees on top of a withdrawal to an Ethereum address, as the web's gas step offers
 * it: one row that names the address the ETH goes to, and under its round button a menu of None
 * and a few dollars of DAI that land as ETH. It shows no button when only None fits.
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
  /** Whether a share fits beside the amount; the menu leaves out one that doesn't. */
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
        {choices.length > 1 && (
          <View style={styles.change}>
            <Menu
              label={sentences(copy.label, choice)}
              actions={choices.map((value) => ({
                label: value === 0n ? copy.none : shown(value),
                selected: value === gas,
                onPress: () => onPick(value),
              }))}
            >
              <View style={styles.reach}>
                <Disc icon="chevron-down" size={CHANGE} tone="control" />
              </View>
            </Menu>
          </View>
        )}
      </ListRow>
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
/** The menu button's face, which its reach takes to 48 points. */
const CHANGE = 28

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
  // A menu answers taps on its face alone, so the button's face takes in its reach, and gives the
  // room back to the row.
  change: { margin: -space[10] },
  reach: { padding: space[10] },
})
