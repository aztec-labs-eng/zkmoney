import type { SavingsLine } from "@obsidion/front-core/headless"

export const selectSavingsShown = (line: Pick<SavingsLine, "lines">, shown: boolean): boolean =>
  shown && line.lines.length > 0
