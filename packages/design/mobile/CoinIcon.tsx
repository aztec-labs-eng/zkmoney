import { View } from "react-native"
import { SvgXml } from "react-native-svg"
import { chainLogos, coinLogos, type ChainName } from "../core/src/logos"
import { Disc } from "./Disc"

export type { ChainName }
import { themedStyles } from "./theme"

/** A chain's logo, on a round tile. */
export function ChainIcon({ chain, size = 24 }: { chain: ChainName; size?: number }) {
  const styles = useStyles()
  return (
    <View style={[styles.round, { width: size, height: size }]}>
      <SvgXml xml={chainLogos[chain]} width={size} height={size} />
    </View>
  )
}

/**
 * A coin's logo, with the logo of the chain it is on as its badge; none without `chain`. A symbol
 * with no logo shows its initial.
 */
export function CoinIcon({
  symbol,
  size = 40,
  chain,
}: {
  symbol: string
  size?: number
  chain?: ChainName
}) {
  const styles = useStyles()
  const logo = coinLogos[symbol.toUpperCase()]
  const badge = Math.round(size * 0.4)
  return (
    <View style={{ width: size, height: size }}>
      {logo ? (
        <SvgXml xml={logo} width={size} height={size} />
      ) : (
        <Disc letter={symbol.slice(0, 1)} tone="control" size={size} />
      )}
      {chain && (
        <View style={[styles.badge, { right: -2, bottom: -2, borderRadius: badge }]}>
          <ChainIcon chain={chain} size={badge} />
        </View>
      )}
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  round: { borderRadius: 999, overflow: "hidden" },
  badge: { position: "absolute", borderWidth: 2, borderColor: color.sheet },
}))
