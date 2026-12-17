import * as actual from "../../../src/ui/portfolio/accountTotals"
import { createDemoMode } from "../../../src/dev/demoFlag"
import type { Figure } from "@obsidion/wallet-features/flows/portfolio/accountTotals"
export * from "../../../src/ui/portfolio/accountTotals"

/** `?totalsFixture=loading`: no figure read yet. `syncing`: the figures known, deposits still syncing. */
const totalsFixture = () =>
  createDemoMode().active() ? new URLSearchParams(location.search).get("totalsFixture") : null

const unknown: Figure = { value: undefined, state: "unknown" }
const provisional = (figure: Figure): Figure =>
  figure.value === undefined ? figure : { ...figure, state: "provisional" }

export const useAccountTotals: typeof actual.useAccountTotals = (feed) => {
  const totals = actual.useAccountTotals(feed)
  const fixture = totalsFixture()
  if (fixture === "syncing")
    return {
      ...totals,
      main: provisional(totals.main),
      savings: provisional(totals.savings),
      invest: provisional(totals.invest),
      total: provisional(totals.total),
    }
  if (fixture === "loading")
    return { ...totals, main: unknown, savings: unknown, invest: unknown, total: unknown }
  return totals
}
