import { Icon } from "@obsidion/web-ds"
import { FLOW_STEPS } from "./flowCopy"

/** 1 Prepare · 2 Review · 3 Sign · 4 Track indicator for the shared flow template. */
export function FlowStepper({ step }: { step: number }) {
  return (
    <div className="rk-trail" style={{ margin: "4px 0 8px" }}>
      {FLOW_STEPS.map((label, i) => {
        const n = i + 1
        const done = n < step
        const active = n === step
        const cls = [
          "rk-trail__chip",
          done && "rk-trail__chip--done",
          active && "rk-trail__chip--current",
        ]
          .filter(Boolean)
          .join(" ")
        return (
          <span key={label} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            {i > 0 && <span className="rk-trail__sep">›</span>}
            <span className={cls}>
              {done ? (
                <Icon name="check" size={12} color="var(--accent-green)" />
              ) : (
                <span>{n}</span>
              )}
              <span>{label}</span>
            </span>
          </span>
        )
      })}
    </div>
  )
}
