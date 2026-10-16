import { Fragment } from "react"
import { ActivityRowVariantContext } from "@obsidion/web-ds"
import { ActivityListSkeleton } from "../Skeletons"
import type { ActivityEntry } from "./useActivityEntries"

/** A short section of an activity feed inside Home. */
export function HomeActivitySection({
  title,
  entries,
  count,
  loading = false,
  onViewAll,
}: {
  title: string
  entries: ActivityEntry[]
  count?: number
  loading?: boolean
  onViewAll?: () => void
}) {
  return (
    <section className="ww-home-activity" aria-label={title}>
      <div className="ww-home-activity__head">
        <h2 className="zkm-type-card-title">
          {title}
          {count !== undefined && <span className="ww-home-activity__count">{count}</span>}
        </h2>
        {onViewAll && (
          <button
            type="button"
            className="zkm-btn-reset zkm-type-body ww-section-viewall"
            aria-label={`View all ${title.toLowerCase()}`}
            onClick={onViewAll}
          >
            View all
          </button>
        )}
      </div>
      <ActivityRowVariantContext.Provider value="compact">
        <div className="ww-home-activity__list">
          {loading ? (
            <ActivityListSkeleton rows={3} />
          ) : (
            entries.map((entry) => <Fragment key={entry.id}>{entry.render()}</Fragment>)
          )}
        </div>
      </ActivityRowVariantContext.Provider>
    </section>
  )
}
