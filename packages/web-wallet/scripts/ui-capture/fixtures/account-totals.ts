import * as actual from "../../../src/features/portfolio/accountTotals"
import { createDemoMode } from "../../../src/dev/demoFlag"
export * from "../../../src/features/portfolio/accountTotals"

/** `?totalsFixture=loading`: no figure read yet. `syncing`: the figures known, deposits still syncing. */
const totalsFixture = () =>
  createDemoMode().active() ? new URLSearchParams(location.search).get("totalsFixture") : null

export const useAccountTotals: typeof actual.useAccountTotals = (feed) => {
  const totals = actual.useAccountTotals(feed)
  const fixture = totalsFixture()
  if (fixture === "syncing") return { ...totals, syncing: true, busy: true }
  if (fixture === "loading")
    return {
      ...totals,
      main: { shown: undefined, known: false, updating: false },
      savings: undefined,
      total: undefined,
      syncing: true,
      busy: true,
    }
  return totals
}
