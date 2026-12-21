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
 * picks its network. Each shows `chain`'s badge and the name it goes by there, from `labels`.
 */
export function CoinPicker({
  coins,
  coin,
  onPick,
  chain = "ethereum",
  labels = {},
}: {
  coins: readonly WithdrawCoin[]
  coin: WithdrawCoin
  onPick(coin: WithdrawCoin): void
  chain?: string
  labels?: Partial<Record<WithdrawCoin, string>>
}) {
  const styles = useStyles()
  const { color } = usePalette()
  const [choosing, setChoosing] = useState(false)
  const others = coins.filter((c) => c !== coin)
  const name = (c: WithdrawCoin) => labels[c] ?? c
  return (
    <>
      <GroupLabel>{copy.arrivesAs}</GroupLabel>
      {/* No label: one would make the row one element, and VoiceOver could not reach Change. */}
      <ListRow leading={<CoinIcon symbol={coin} chain={chain} size={40} />}>
        <Text variant="label" style={styles.grow}>
          {name(coin)}
        </Text>
        {others.length > 0 && (
          <TextButton
            label={copy.change}
            icon={choosing ? "chevron-up" : "chevron-down"}
            expanded={choosing}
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
              leading={<CoinIcon symbol={c} chain={chain} size={32} />}
              title={name(c)}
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
