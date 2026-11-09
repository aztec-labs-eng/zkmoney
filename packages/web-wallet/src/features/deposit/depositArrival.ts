import { useEffect, useState } from "react"
import { bestEffort } from "@obsidion/core/errors"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  depositArrivalMinutes,
  depositArrivalSeconds,
  memoryStore,
  useStore,
  serviceStatus,
} from "@obsidion/front-core"
import { useSession } from "../../session/session"

const NO_CLOCK = memoryStore(0).readonly

export interface ArrivalGrid {
  l1GenesisTime: number
  slotDuration: number
}

/** The rollup's slot grid. The read starts inside the chain, so a node that throws on call rejects. */
export async function loadArrivalGrid(
  node: Pick<AztecNode, "getL1Constants">,
): Promise<ArrivalGrid> {
  const constants = await Promise.resolve().then(() => node.getL1Constants())
  return { l1GenesisTime: Number(constants.l1GenesisTime), slotDuration: constants.slotDuration }
}

/**
 * Minutes until a deposit spotted now would credit the balance, from the rollup's slot grid.
 * Unknown while the read is out or once it failed.
 */
export function useDepositArrivalMinutes(): number | undefined {
  const { wallet, page } = useSession()
  const built = useStore(wallet, serviceStatus) === "ready"
  const [grid, setGrid] = useState<ArrivalGrid>()
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (!built) return
    let live = true
    void bestEffort(
      "unknown",
      wallet
        .ready()
        .then(({ node }) => loadArrivalGrid(node))
        .then((loaded) => live && setGrid(loaded)),
    )
    return () => {
      live = false
    }
  }, [built, wallet])

  // The clock ticks only once the grid is read.
  const { wallClock } = page
  const nowSeconds = Math.floor(useStore(grid ? wallClock : NO_CLOCK) / 1000)
  return grid && depositArrivalMinutes(depositArrivalSeconds({ nowSeconds, ...grid }))
}
