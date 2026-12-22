import { SkyEscrowFactoryAbi } from "@obsidion/app-client/sky/sky_savings.js"
import type { Address, PublicClient } from "viem"

export interface SkyFactoryPortals {
  daiPortal: Address
  sUsdsPortal: Address
}

export async function readSkyFactoryPortals(
  client: Pick<PublicClient, "readContract">,
  factory: Address,
): Promise<SkyFactoryPortals> {
  const read = (functionName: "DAI_PORTAL" | "SUSDS_PORTAL") =>
    client.readContract({ address: factory, abi: SkyEscrowFactoryAbi, functionName })
  const [daiPortal, sUsdsPortal] = await Promise.all([read("DAI_PORTAL"), read("SUSDS_PORTAL")])
  return { daiPortal, sUsdsPortal }
}
