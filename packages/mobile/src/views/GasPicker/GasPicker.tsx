import withdrawCopy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"
import { GAS_CHIPS, GAS_UNIT } from "@obsidion/wallet-features/withdraw/gasShare"
import { StyleSheet, View } from "react-native"
import { Chip, ChipRow, GroupLabel, space, StatusBadge, Text } from "@obsidion/mobile-ds"
import { dollars } from "../../logic/amount/amount"
import { fill } from "../../logic/fill/fill"

const copy = withdrawCopy.gas

/**
 * ETH for network fees on top of a withdrawal to an Ethereum address, as the web's gas step offers
 * it: None, then a few dollars of DAI that land as ETH.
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
  /** Whether the balance covers a share beside the amount; one it doesn't dims, None never. */
  fits(gas: bigint): boolean
  /** What else arrives, `…` while it is priced: `24.87 USDC`. */
  lands?: { received: string; coin: string }
  onPick(gas: bigint): void
}) {
  const shown = (value: bigint) => dollars(value.toString(), 18).replace(/\.00$/, "")
  return (
    <View style={styles.section}>
      <View style={styles.head}>
        <GroupLabel>{copy.label}</GroupLabel>
        <StatusBadge label={hasEth ? copy.hasEth : copy.noEth} tone="cancelled" />
      </View>
      <Text variant="caption" tone="secondary">
        {fill(hasEth ? copy.hasEthBody : copy.noEthBody, { name })}
      </Text>
      <ChipRow>
        {GAS_CHIPS.map((value) => (
          <Chip
            key={value.toString()}
            label={value === 0n ? copy.none : fill(copy.chip, { amount: String(value / GAS_UNIT) })}
            active={value === gas}
            disabled={value > 0n && !fits(value)}
            onPress={() => onPick(value)}
          />
        ))}
      </ChipRow>
      {lands && (
        <Text variant="fine" tone="secondary">
          {gas === 0n ? fill(copy.noShare, lands) : fill(copy.share, { gas: shown(gas), ...lands })}
        </Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  section: { gap: space[8] },
  head: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[8],
  },
})
