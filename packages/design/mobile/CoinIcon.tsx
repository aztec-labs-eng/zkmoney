import { View } from "react-native"
import { SvgXml } from "react-native-svg"
import { chainLogos, coinLogos } from "../core/src/logos"
import { Disc } from "./Disc"
import { themedStyles } from "./theme"

/**
 * A chain's logo, on a round tile, found by its name in any case. A chain with no logo shows its
 * initial, which VoiceOver skips: the name beside it says the chain.
 */
export function ChainIcon({ chain, size = 24 }: { chain: string; size?: number }) {
  const styles = useStyles()
  const logo = (chainLogos as Record<string, string>)[chain.toLowerCase()]
  if (!logo)
    return (
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Disc letter={chain.slice(0, 1)} tone="control" size={size} />
      </View>
    )
  return (
    <View style={[styles.round, { width: size, height: size }]}>
      <SvgXml xml={logo} width={size} height={size} />
    </View>
  )
}

/**
 * A coin's logo, with the logo of the chain it is on as its badge, by the chain's name in any case;
 * none without `chain`. A symbol with no logo shows its initial.
 */
export function CoinIcon({
  symbol,
  size = 40,
  chain,
}: {
  symbol: string
  size?: number
  chain?: string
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
        <View style={[styles.badge, { right: -2, bottom: -2 }]}>
          <ChainIcon chain={chain} size={badge} />
        </View>
      )}
    </View>
  )
}

// The badge sits on the coin with no ring, as the web wallet's does.
const useStyles = themedStyles(() => ({
  round: { borderRadius: 999, overflow: "hidden" },
  badge: { position: "absolute" },
}))
