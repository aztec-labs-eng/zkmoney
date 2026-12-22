import { Shimmer, SkeletonBlock } from "@obsidion/web-ds"

function ActivityRowSkeleton() {
  return (
    <Shimmer>
      <div className="zkm-activity-row">
        <div className="zkm-activity-row__top">
          <SkeletonBlock width={40} height={40} radius={20} />
          <div className="zkm-activity-row__who">
            <SkeletonBlock width={130} height={14} />
            <SkeletonBlock width={90} height={11} />
          </div>
          <div className="zkm-activity-row__right">
            <SkeletonBlock width={72} height={14} />
          </div>
        </div>
      </div>
    </Shimmer>
  )
}

export function ActivityListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <ActivityRowSkeleton key={i} />
      ))}
    </>
  )
}

export function BalanceSkeleton({ width = 190, height = 46 }: { width?: number; height?: number }) {
  return (
    <Shimmer style={{ width: "fit-content", margin: "6px 0" }}>
      <SkeletonBlock width={width} height={height} radius={12} />
    </Shimmer>
  )
}

export function TextSkeleton({ width = 120 }: { width?: number }) {
  return (
    <Shimmer style={{ width: "fit-content" }}>
      <SkeletonBlock width={width} height={14} />
    </Shimmer>
  )
}
