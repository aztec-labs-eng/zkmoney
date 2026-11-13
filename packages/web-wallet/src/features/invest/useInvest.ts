import { useAfter, useStore, type After } from "@obsidion/front-core"
import { useSession } from "../../session/session"
import type { InvestLine } from "./investLine"

/** Invest shows after the first balance. */
const SHOWN_AFTER: After = { firstBalance: true }

/** The session's Invest for a view: its lines, and whether Invest shows. */
export function useInvest(): InvestLine & { available: boolean } {
  const { milestones, investLine } = useSession()
  const shown = useAfter(milestones, SHOWN_AFTER)
  const line = useStore(investLine)
  return { available: shown && line.lines.length > 0, ...line }
}
