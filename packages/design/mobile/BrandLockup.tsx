import { Image, Text, View } from "react-native"
import { radius, space, type } from "./tokens"
import { themedStyles } from "./theme"

/** The app tile and the wordmark. */
export function BrandLockup() {
  const styles = useStyles()
  return (
    <View style={styles.brand} accessible accessibilityLabel="zk.money">
      <View style={styles.tile}>
        <Image source={require("./assets/app-icon-glow.webp")} style={styles.art} />
        <Text style={[styles.tileText, { top: 13 }]}>zk.</Text>
        <Text style={[styles.tileText, { top: 21 }]}>money</Text>
      </View>
      <Text style={styles.wordmark}>zk.money</Text>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  brand: { flexDirection: "row", alignItems: "center", gap: space[12] },
  tile: {
    width: 44,
    height: 44,
    borderRadius: radius[8],
    overflow: "hidden",
    backgroundColor: color.brandTile,
  },
  art: { position: "absolute", left: -16, top: 26, width: 73, height: 34 },
  tileText: {
    position: "absolute",
    left: 6,
    fontFamily: type.wordmark.fontFamily,
    fontSize: 10.5,
    lineHeight: 10,
    letterSpacing: -0.25,
    color: color.brandText,
  },
  wordmark: { ...type.wordmark, color: color.textPrimary },
}))
