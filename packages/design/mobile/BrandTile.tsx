import { Image, Text, View } from "react-native"
import { radius, type } from "./tokens"
import { themedStyles } from "./theme"

/** The web tile's side, which the art below is laid out on. */
const SIDE = 44

/** The app's tile: "zk." over "money" on the glow, as the web wallet draws it, at `size` points. */
export function BrandTile({ size = SIDE }: { size?: number }) {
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
}))
