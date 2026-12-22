import { useMemo } from "react"
import type { ArrivalGrid, Page, QueryEntry } from "@obsidion/front-core/headless"
import * as actual from "@obsidion/wallet-features/flows/paylink/useClaimCountdown"
import { fixtureState } from "./control"
export * from "@obsidion/wallet-features/flows/paylink/useClaimCountdown"

const grids = new WeakMap<Page, QueryEntry<ArrivalGrid>>()
const captureGrid = (page: Page) => {
  const held = grids.get(page)
  if (held) return held
  const grid = page.query<[], ArrivalGrid>("captureSlotGrid", {
    load: async () => ({ l1GenesisTime: 0, slotDuration: 1 }),
  })()
  grids.set(page, grid)
  return grid
}

export const useClaimCountdown: typeof actual.useClaimCountdown = (session, ...rest) => {
  const fixture = fixtureState() !== null
  const shown = useMemo(
    () =>
      fixture
        ? {
            page: Object.assign(Object.create(session.page), {
              slotGrid: captureGrid(session.page),
            }),
          }
        : session,
    [session, fixture],
  )
  return actual.useClaimCountdown(shown, ...rest)
}
