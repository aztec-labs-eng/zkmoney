import type { ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"

export interface ActionRowProps {
  icon: ReactNode
  title: string
  /** "Early access" on the past-zk.money row, "Queue jump" on the rest. */
  reward: string
  /** Completion state, e.g. "Verified", "Completed", "3 joined". Rendered with a check. */
  status?: string
  /** Omitted once an action can no longer be taken. The invite row keeps its CTA forever. */
  cta?: { label: string; onClick: () => void }
}

/** One row of "Additional ways to earn early access". */
export function ActionRow({ icon, title, reward, status, cta }: ActionRowProps) {
  return (
    <li className="lc-action">
      <span className="lc-action__icon">{icon}</span>
      <span className="lc-action__text">
        <span className="lc-action__title">{title}</span>
        <span className="lc-action__reward">{reward}</span>
      </span>
      {status && (
        <span className="lc-action__status">
          <Icon name="check" size={10} color="var(--accent-green)" strokeWidth={2.6} />
          {status}
        </span>
      )}
      {cta && (
        <button type="button" className="lc-action__cta" onClick={cta.onClick}>
          {cta.label}
          <Icon name="share-box" size={10} />
        </button>
      )}
    </li>
  )
}
