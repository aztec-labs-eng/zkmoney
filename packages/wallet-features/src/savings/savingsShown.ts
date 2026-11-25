import type { SavingsLine } from "@obsidion/front-core/headless"

/** Whether Savings shows: once the first balance is in (`shown`), and only to an account with a line. */
export const selectSavingsShown = (line: Pick<SavingsLine, "lines">, shown: boolean): boolean =>
  shown && line.lines.length > 0
