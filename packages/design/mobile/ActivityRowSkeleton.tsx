import { Fragment } from "react"
import { StyleSheet, View } from "react-native"
import { Divider } from "./Divider"
import { Shimmer, SkeletonBlock } from "./Shimmer"
import { radius, size, skeleton, space } from "./tokens"

/** Placeholder rows while a feed loads, at the size of the rows they stand in for. */
export function ActivityRowSkeleton({ rows }: { rows: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <Fragment key={i}>
          {i > 0 && <Divider />}
          <Shimmer style={styles.row}>
            <SkeletonBlock width={size.rowMark} height={size.rowMark} radius={radius.full} />
            <View style={styles.who}>
              <SkeletonBlock {...skeleton.title} />
              <SkeletonBlock {...skeleton.time} />
            </View>
            <SkeletonBlock {...skeleton.amount} />
          </Shimmer>
        </Fragment>
      ))}
    </>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[16],
    paddingVertical: space[12],
    paddingHorizontal: space[16],
  },
  who: { flex: 1, gap: space[8] },
})
