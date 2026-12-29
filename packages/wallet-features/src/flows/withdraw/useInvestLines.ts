import type { InvestLineFigures, Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/** The investing assets and the units of each, as Investments reads them, for the From picker. */
export const useInvestLines = ({
  investLine,
}: Pick<Session, "investLine">): readonly InvestLineFigures[] => useStore(investLine).lines
