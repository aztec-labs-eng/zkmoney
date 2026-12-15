import type { WithdrawCoin } from "@obsidion/mobile-engine/protocol"
import { useState } from "react"
import { View } from "react-native"
import {
  CoinIcon,
  GroupLabel,
  ListRow,
  radius,
  space,
  Text,
  TextButton,
  themedStyles,
  usePalette,
} from "@obsidion/mobile-ds"
import { copy } from "./CoinPicker.copy"

/**
 * The coin a withdrawal arrives as, with the others the address takes under Change, as Add money
 * picks its network.
 */
export function CoinPicker({
  coins,
  coin,
  onPick,
}: {
  coins: readonly WithdrawCoin[]
  coin: WithdrawCoin
  onPick(coin: WithdrawCoin): void
}) {
  const styles = useStyles()
  const { color } = usePalette()
  const [choosing, setChoosing] = useState(false)
  const others = coins.filter((c) => c !== coin)
  return (
    <>
      <GroupLabel>{copy.arrivesAs}</GroupLabel>
      <ListRow
        leading={<CoinIcon symbol={coin} chain="ethereum" size={40} />}
        accessibilityLabel={coin}
      >
        <Text variant="label" style={styles.grow}>
          {coin}
        </Text>
        {others.length > 0 && (
          <TextButton
            label={copy.change}
            icon={choosing ? "chevron-up" : "chevron-down"}
            onPress={() => setChoosing((open) => !open)}
          />
        )}
      </ListRow>
      {choosing && (
        <View style={[styles.list, { backgroundColor: color.tile }]}>
          {others.map((c) => (
            <ListRow
              key={c}
              size="large"
              leading={<CoinIcon symbol={c} chain="ethereum" size={32} />}
              title={c}
              onPress={() => {
                onPick(c)
                setChoosing(false)
              }}
            />
          ))}
        </View>
      )}
    </>
  )
}

const useStyles = themedStyles(() => ({
  grow: { flex: 1 },
  list: { borderRadius: radius[16], paddingHorizontal: space[8] },
}))
