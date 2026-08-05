import { Icon } from "@obsidion/web-ds"
import type { ItemLifecycle } from "../domain"
import { ITEM_LIFECYCLE, LIFECYCLE_LABELS } from "../domain"

/** The shared Found -> Provable -> Authorized -> Submitted -> Confirmed chip strip. */
export function ItemLifecycleTrail({ current }: { current: ItemLifecycle }) {
  const currentIndex = ITEM_LIFECYCLE.indexOf(current)
  return (
    <div className="rk-trail">
      {ITEM_LIFECYCLE.map((state, i) => {
        const done = i < currentIndex || current === "confirmed"
        const active = i === currentIndex && current !== "confirmed"
        const cls = [
          "rk-trail__chip",
          done && "rk-trail__chip--done",
          active && "rk-trail__chip--current",
        ]
          .filter(Boolean)
          .join(" ")
        return (
          <span key={state} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            {i > 0 && <span className="rk-trail__sep">›</span>}
            <span className={cls}>
              {done && <Icon name="check" size={12} color="var(--accent-green)" />}
              {LIFECYCLE_LABELS[state]}
            </span>
          </span>
        )
      })}
    </div>
  )
}
