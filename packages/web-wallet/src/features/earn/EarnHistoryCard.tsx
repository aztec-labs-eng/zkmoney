/**
 * The Earn page's history: one `EarnMoveRow` per move between Home and Earn, the ones still on
 * their way first. Each row's view is derived here at render from `now` and the rail's health, so
 * the card keeps no clock and stores nothing. The range picker filters by when a move started.
 */
import { useId, useState } from "react"
import {
  EARN_TERMINAL_PHASES,
  earnMoveView,
  type EarnHealth,
  type EarnMove,
  type EarnMoveExit,
  type EarnMoveView,
  type EarnMoveViewOptions,
} from "@obsidion/front-core"
import { EarnMoveRow } from "./EarnMoveRow"

const RANGES = { "all": "All time", "30d": "30 days", "7d": "7 days" } as const
type Range = keyof typeof RANGES
const RANGE_MS: Record<Range, number> = { "all": Infinity, "30d": 30 * 864e5, "7d": 7 * 864e5 }

export interface EarnHistoryCardProps {
  moves: EarnMove[]
  health: EarnHealth
  now: number
  onCheckAgain: (moveId: string) => void
  /** Reaches every row unchanged; nothing fires until the exit sheet lands. */
  onExit?: (moveId: string, exit: EarnMoveExit) => void
  /** The wallet connected for L1 self-submits; a paused exit offers raw sUSDS only to it. */
  connectedL1Address?: string
  viewOptions?: EarnMoveViewOptions
}

/** Pending above settled, newest first within each, as `earnSummary` orders its lists. */
function rowOrder(a: EarnMoveView, b: EarnMoveView): number {
  const settled = (view: EarnMoveView) => (EARN_TERMINAL_PHASES.has(view.move.phase) ? 1 : 0)
  return settled(a) - settled(b) || b.move.startTime - a.move.startTime
}

export function EarnHistoryCard({
  moves,
  health,
  now,
  onCheckAgain,
  onExit,
  connectedL1Address,
  viewOptions,
}: EarnHistoryCardProps) {
  const [range, setRange] = useState<Range>("all")
  const [expanded, setExpanded] = useState(false)
  const listId = useId()
  const rows = moves
    .filter((move) => now - move.startTime <= RANGE_MS[range])
    .map((move) =>
      earnMoveView(move, now, health, {
        ...viewOptions,
        connectedL1Address: connectedL1Address ?? viewOptions?.connectedL1Address,
      }),
    )
    .sort(rowOrder)
  return (
    <section className="ww-earn-card ww-earn-history" aria-label="Savings history">
      <div className="ww-earn-history__controls">
        <span className="ww-earn-hero__head">History</span>
        <select
          className="ww-earn-range"
          aria-label="Period"
          value={range}
          onChange={(e) => {
            setRange(e.target.value as Range)
            setExpanded(false)
          }}
        >
          {(Object.keys(RANGES) as Range[]).map((key) => (
            <option key={key} value={key}>
              {RANGES[key]}
            </option>
          ))}
        </select>
      </div>
      <div className="ww-earn-history__list" id={listId}>
        {(expanded ? rows : rows.slice(0, 5)).map((view) => (
          <EarnMoveRow key={view.move.id} view={view} onCheckAgain={onCheckAgain} onExit={onExit} />
        ))}
        {rows.length === 0 && (
          <span className="ww-earn-history__empty">
            {moves.length === 0 ? "No transactions yet" : "Nothing in this period."}
          </span>
        )}
      </div>
      {rows.length > 5 && (
        <button
          type="button"
          className="zkm-btn-reset ww-earn-history__more"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show less" : "See all"}
        </button>
      )}
    </section>
  )
}
