import { Image, Text, View } from "react-native"
import { Avatar } from "./Avatar"
import { radius, type } from "./tokens"
import { themedStyles } from "./theme"

/** The web tile's side, which the art below is laid out on. */
const SIDE = 44

/**
 * The app's tile: "zk." over "money" on the glow, as the web wallet draws it, at `size` points.
 * With `account`, that @tag's initial on a disc at its foot's corner, ringed in the page's color.
 */
export function BrandTile({ size = SIDE, account }: { size?: number; account?: string }) {
  const styles = useStyles()
  const offset = (size - SIDE) / 2
  return (
    <View style={{ width: size, height: size }}>
      <View
        style={[styles.tile, { left: offset, top: offset, transform: [{ scale: size / SIDE }] }]}
      >
        <Image source={require("./assets/app-icon-glow.webp")} style={styles.art} />
        <Text allowFontScaling={false} style={[styles.text, { top: 13 }]}>
          zk.
        </Text>
        <Text allowFontScaling={false} style={[styles.text, { top: 21 }]}>
          money
        </Text>
      </View>
      {account && <Badge tile={size} account={account} />}
    </View>
  )
}

/**
 * The account's disc on the tile: 44 points with a 4-point ring on the 120-point tile, its center
 * 110 points in from the tile's top left, so it overhangs the corner by 16, as Paper draws it.
 */
function Badge({ tile, account }: { tile: number; account: string }) {
  const styles = useStyles()
  const disc = (tile * 44) / 120
  const ring = tile / 30
  const side = disc + ring * 2
  return (
    <View
      style={[
        styles.ring,
        { left: tile * 0.7, top: tile * 0.7, width: side, height: side, padding: ring },
      ]}
    >
      <Avatar name={account} size={disc} />
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  tile: {
    position: "absolute",
    width: SIDE,
    height: SIDE,
    borderRadius: radius[8],
    overflow: "hidden",
    backgroundColor: color.brandTile,
  },
  art: { position: "absolute", left: -16, top: 26, width: 73, height: 34 },
  text: {
    position: "absolute",
    left: 6,
    fontFamily: type.wordmark.fontFamily,
    fontSize: 10.5,
    lineHeight: 10,
    letterSpacing: -0.25,
    color: color.brandText,
  },
  ring: { position: "absolute", borderRadius: radius.full, backgroundColor: color.canvas },
}))
