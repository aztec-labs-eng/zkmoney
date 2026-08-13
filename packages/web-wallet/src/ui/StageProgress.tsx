import { Card, Icon, Spinner } from "@obsidion/web-ds"

export interface Stage {
  key: string
  label: string
}

/**
 * Vertical progress list for long-running flows (sponsored setup, paylink
 * proving): done stages get a green check, the active one a spinner, the rest
 * stay dimmed.
 */
export function StageProgress({ stages, activeKey }: { stages: Stage[]; activeKey?: string }) {
  // An unset (or unknown) activeKey means the flow just started: first stage active, none done.
  const found = stages.findIndex((s) => s.key === activeKey)
  const activeIndex = found === -1 ? 0 : found
  return (
    <Card radius={16} padding={16} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {stages.map((stage, i) => {
        const state = i < activeIndex ? "done" : i === activeIndex ? "active" : "pending"
        return (
          <div key={stage.key} style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span style={{ width: 20, display: "flex", justifyContent: "center" }}>
              {state === "done" && <Icon name="check-circle" size={18} color="var(--accent-green)" />}
              {state === "active" && <Spinner size={14} />}
              {state === "pending" && (
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    background: "var(--surface-strong)",
                  }}
                />
              )}
            </span>
            <span
              style={{
                fontSize: 13,
                color: state === "pending" ? "var(--text-secondary)" : "var(--text-primary)",
              }}
            >
              {stage.label}
            </span>
          </div>
        )
      })}
    </Card>
  )
}
