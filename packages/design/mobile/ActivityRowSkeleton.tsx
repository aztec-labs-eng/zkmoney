import { View } from "react-native"
import { Shimmer, SkeletonBlock } from "./Shimmer"
import { radius, size, skeleton, space } from "./tokens"
import { themedStyles } from "./theme"

/** Placeholder rows while a feed loads, at the size of the rows they stand in for. */
export function ActivityRowSkeleton({ rows }: { rows: number }) {
  const styles = useStyles()
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <Shimmer key={i} style={styles.row}>
          <SkeletonBlock width={size.rowMark} height={size.rowMark} radius={radius.full} />
          <View style={styles.who}>
            <SkeletonBlock {...skeleton.title} />
            <SkeletonBlock {...skeleton.time} />
          </View>
          <SkeletonBlock {...skeleton.amount} />
        </Shimmer>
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
}))
