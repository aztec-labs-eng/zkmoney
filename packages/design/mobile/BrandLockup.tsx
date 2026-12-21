import { Text, View } from "react-native"
import { BrandTile } from "./BrandTile"
import { space, type } from "./tokens"
import { themedStyles } from "./theme"

/** The app tile and the wordmark. */
export function BrandLockup() {
  const styles = useStyles()
  return (
    <View style={styles.brand} accessible accessibilityLabel="zk.money">
      <BrandTile />
      <Text style={styles.wordmark}>zk.money</Text>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  brand: { flexDirection: "row", alignItems: "center", gap: space[12] },
  wordmark: { ...type.wordmark, color: color.textPrimary },
}))
