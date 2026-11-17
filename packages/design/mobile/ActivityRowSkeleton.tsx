import { StyleSheet, View } from "react-native"
import { color, radius, shadow, size, skeleton, space } from "./tokens"

/** The web wallet's `ActivityListSkeleton`: placeholder rows while a feed loads. */
export function ActivityRowSkeleton({ rows }: { rows: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={styles.row}>
          <View style={[styles.block, styles.avatar]} />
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

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[8],
    padding: space[12],
    borderRadius: radius[12],
    backgroundColor: color.group,
    boxShadow: shadow.rowRim,
  },
  who: { flex: 1, gap: space[4] },
  block: { borderRadius: radius[8], backgroundColor: color.group },
  avatar: { width: size.avatar, height: size.avatar, borderRadius: radius.full },
})
