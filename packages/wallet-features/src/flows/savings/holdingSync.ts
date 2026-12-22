import type { BalanceView, SavingsLine } from "@obsidion/front-core/headless"
import { tokensSync, type FigureSync } from "../../balanceFigure"

export const holdingSync = (
  savings: SavingsLine,
  holdingId: string,
  view: Pick<BalanceView, "syncing" | "readTokens">,
): FigureSync =>
  tokensSync(
    view,
    savings.lines.flatMap(({ line }) => (line.id === holdingId ? [line.l2Token] : [])),
  )
