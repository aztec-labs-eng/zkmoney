import type { EarnSummary } from "@obsidion/front-core"

const MILESTONES = [7, 30, 100]

export function EarnStreak({ summary, hydrated }: { summary: EarnSummary; hydrated: boolean }) {
  if (!hydrated) return null
  const days = summary.streakDays
  const active = summary.funded && days !== null
  const next = MILESTONES.find((milestone) => milestone > (days ?? 0))
  const goal = next ?? 100
  const title = !summary.funded
    ? "Start your earning streak"
    : days === null
    ? "You're earning"
    : days === 0
    ? "Your earning streak starts today"
    : `You've been earning for ${days} ${days === 1 ? "day" : "days"}`

  return (
    <section className="ww-earn-streak" aria-label="Earning streak">
      <div className="ww-earn-streak__head">
        <b>{title}</b>
        {active && (
          <span>{next ? `Next milestone: ${next} days` : "100-day milestone reached"}</span>
        )}
      </div>
      <p>
        {summary.funded
          ? "Your streak grows while you have funds in Savings. No daily check-ins needed."
          : "Add funds to Savings to start counting the days."}
      </p>
      {(!summary.funded || active) && (
        <>
          <div
            className="ww-earn-streak__bar"
            role="progressbar"
            aria-label="Earning streak milestone"
            aria-valuemin={0}
            aria-valuemax={goal}
            aria-valuenow={Math.min(days ?? 0, goal)}
            aria-valuetext={`${days ?? 0} days. ${
              next ? `Next milestone at ${next} days.` : "100-day milestone reached."
            }`}
          >
            <i style={{ width: `${Math.min((days ?? 0) / goal, 1) * 100}%` }} />
          </div>
          <div className="ww-earn-streak__milestones">
            {MILESTONES.map((milestone) => (
              <span key={milestone} data-reached={(active && days >= milestone) || undefined}>
                {active && days >= milestone && <span aria-label="Reached">✓ </span>}
                {milestone} days
              </span>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
