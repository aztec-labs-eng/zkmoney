import { View } from "react-native"
import { radius, skeleton } from "./tokens"
import { themedStyles } from "./theme"

/** The balance's placeholder while it is read: a block where the figure will be. */
export function BalanceSkeleton() {
  const styles = useStyles()
  return <View style={[styles.block, skeleton.balance]} />
}

const useStyles = themedStyles(({ color }) => ({
  block: { borderRadius: radius[12], backgroundColor: color.control },
}))
