import type { AztecNode } from "@aztec-labs/aztec.js/node"

export interface ArrivalGrid {
  l1GenesisTime: number
  slotDuration: number
}

export async function loadArrivalGrid(
  node: Pick<AztecNode, "getL1Constants">,
): Promise<ArrivalGrid> {
  const constants = await Promise.resolve().then(() => node.getL1Constants())
  return { l1GenesisTime: Number(constants.l1GenesisTime), slotDuration: constants.slotDuration }
}
