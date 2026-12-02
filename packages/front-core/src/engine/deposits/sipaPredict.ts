import { decodeAbiParameters, type Address, type PublicClient } from "viem"
import { predictSipaAddress } from "@obsidion/sdk"
import type { EncodedSipaDeploy, SipaRecoverCandidate } from "../../oxide/sipaRecovery"
import { WalletError } from "../errors"

/** The address `candidate` deploys to, read from its own factory. */
export async function predictSipaCandidate(
  publicClient: PublicClient,
  candidate: SipaRecoverCandidate | EncodedSipaDeploy,
): Promise<Address> {
  if ("deployCall" in candidate) {
    // `deploySIPA` returns the clone's address, so a simulated call predicts it in any ABI.
    const { data } = await publicClient.call({
      to: candidate.sipaFactory,
      data: candidate.deployCall,
    })
    if (!data)
      throw new WalletError("config.invalid", `${candidate.sipaFactory} returned no SIPA address`)
    return decodeAbiParameters([{ type: "address" }], data)[0]
  }
  return predictSipaAddress(publicClient, candidate.sipaFactory, candidate.args)
}
