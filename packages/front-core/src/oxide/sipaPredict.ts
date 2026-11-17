import { decodeAbiParameters, type Address, type PublicClient } from "viem"
import { predictLegacySIPA, predictSIPA } from "@obsidion/sdk"
import { WalletError } from "../engine/errors"
import type { EncodedSipaDeploy, SipaRecoverCandidate } from "./sipaRecovery"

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
    if (!data) throw new WalletError("config.invalid", `${candidate.sipaFactory} returned no SIPA address`)
    return decodeAbiParameters([{ type: "address" }], data)[0]
  }
  return candidate.protocol === "legacy-eoa"
    ? predictLegacySIPA(publicClient, candidate.sipaFactory, candidate.args)
    : predictSIPA(
        publicClient as never,
        candidate.sipaFactory,
        candidate.args.implementation,
        candidate.args.intentHash,
        candidate.args.recoveryCommitment,
        candidate.args.rollupVersion,
        candidate.args.resweepable,
        candidate.args.forwardingTable,
      )
}

/** Whether the SIPA clone already exists on L1. */
export async function readSipaDeployed(
  publicClient: Pick<PublicClient, "getCode">,
  sipa: Address,
): Promise<boolean> {
  const code = await publicClient.getCode({ address: sipa })
  return !!code && code !== "0x"
}
