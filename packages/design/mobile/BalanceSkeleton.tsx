import { Shimmer, SkeletonBlock } from "./Shimmer"
import { radius, skeleton } from "./tokens"

/** The balance's placeholder while it is read: a block where the figure will be. */
export function BalanceSkeleton() {
  return (
    <Shimmer style={skeleton.balance}>
      <SkeletonBlock {...skeleton.balance} radius={radius[12]} />
    </Shimmer>
  )
}
