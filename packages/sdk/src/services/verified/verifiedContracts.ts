/**
 * The L2 contracts of the bridge's `verification` that Oxide deploys, registered in the wallet's
 * PXE from Oxide's pins so the wallet can read and call them.
 */
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  ensureContractRegisteredInPXE,
  getDepositAuthArtifact,
  getZkPassportCredentialsArtifact,
  getZkPassportPolicyEvaluatorArtifact,
} from "@obsidion/contracts"

import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { DepositAuthHandle } from "./depositAuthorization.js"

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

/** Oxide's ZkPassportPolicyEvaluator at `address`, registered in the wallet's PXE once. */
export async function policyEvaluatorContract(
  wallet: ObsidionWallet,
  address: AztecAddress,
): Promise<Contract> {
  await ensureContractRegisteredInPXE(
    wallet.pxe,
    wallet.node,
    address,
    getZkPassportPolicyEvaluatorArtifact,
  )
  return Contract.at(address, await getZkPassportPolicyEvaluatorArtifact(), wallet)
}

/** Oxide's DepositAuth at `address`, registered in the wallet's PXE once. */
export async function depositAuthContract(
  wallet: ObsidionWallet,
  address: AztecAddress,
): Promise<DepositAuthHandle> {
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, address, getDepositAuthArtifact)
  const { methods } = await Contract.at(address, await getDepositAuthArtifact(), wallet)
  return {
    methods: {
      authorize: (...args) => methods.authorize!(...args),
      get_limit: (...args) => methods.get_limit!(...args),
    },
  }
}
