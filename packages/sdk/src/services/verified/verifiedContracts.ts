/**
 * The L2 contracts of the bridge's `verification` that Oxide deploys, registered in the wallet's
 * PXE from Oxide's pins so the wallet can read and call them.
 */
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  ensureContractRegisteredInPXE,
  getZkPassportCredentialsArtifact,
} from "@obsidion/contracts"

import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"

/** Oxide's ZkPassportCredentials at `address`, registered in the wallet's PXE once. */
export async function credentialsContract(
  wallet: ObsidionWallet,
  address: AztecAddress,
): Promise<Contract> {
  await ensureContractRegisteredInPXE(
    wallet.pxe,
    wallet.node,
    address,
    getZkPassportCredentialsArtifact,
  )
  return Contract.at(address, await getZkPassportCredentialsArtifact(), wallet)
}
