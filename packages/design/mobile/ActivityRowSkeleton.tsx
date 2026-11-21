import { View } from "react-native"
import { radius, size, skeleton, space } from "./tokens"
import { themedStyles } from "./theme"

/** Placeholder rows while a feed loads, at the size of the rows they stand in for. */
export function ActivityRowSkeleton({ rows }: { rows: number }) {
  const styles = useStyles()
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={styles.row}>
          <View style={[styles.block, styles.mark]} />
          <View style={styles.who}>
            <View style={[styles.block, skeleton.title]} />
            <View style={[styles.block, skeleton.time]} />
          </View>
          <View style={[styles.block, skeleton.amount]} />
        </View>
      ))}
    </>
  )
}

const useStyles = themedStyles(({ color }) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[16],
    paddingVertical: space[12],
    paddingHorizontal: space[16],
    borderRadius: radius[16],
    borderWidth: 1,
    borderColor: color.tile,
    backgroundColor: color.canvas,
  },
  who: { flex: 1, gap: space[8] },
  block: { borderRadius: radius[8], backgroundColor: color.control },
  mark: { width: size.rowMark, height: size.rowMark, borderRadius: radius.full },
}))
