import { Card, TopNavBar } from "@obsidion/web-ds"

/** Activity tab — empty state until wallet flows are wired (v5). */
export function ActivityScreen() {
  return (
    <>
      <TopNavBar title="Activity" />
      <section style={{ marginTop: 20 }}>
        <Card>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            Nothing here yet. Transactions will show up as soon as you make your first one.
          </div>
        </Card>
      </section>
    </>
  )
}
