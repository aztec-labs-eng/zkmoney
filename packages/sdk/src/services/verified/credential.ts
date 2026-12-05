/**
 * An account's zkPassport credential for the policy of the bridge's `verification`, read from
 * Oxide's ZkPassportCredentials.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"

import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { credentialsContract } from "./verifiedContracts.js"

/** A credential the account holds for a policy. */
export interface HeldCredential {
  /** The latest expiry of the account's credentials for the policy, Unix seconds. */
  validUntil: number
}

/** `owner`'s credential for `policyId`, or null when it holds none. `owner` is this PXE's account. */
export async function readCredential(
  wallet: ObsidionWallet,
  credentials: AztecAddress,
  owner: AztecAddress,
  policyId: number,
): Promise<HeldCredential | null> {
  const contract = await credentialsContract(wallet, credentials)
  // Reads `owner`'s notes, so it runs in `owner`'s scope.
  const { result } = await contract.methods.valid_until!(owner, policyId).simulate({ from: owner })
  const validUntil = Number(result)
  return validUntil === 0 ? null : { validUntil }
}

/** The countries a proof for `policyId` must exclude, as ISO alpha-3 codes. */
export async function readExcludedNationalities(
  wallet: ObsidionWallet,
  credentials: AztecAddress,
  policyId: number,
): Promise<string[]> {
  const contract = await credentialsContract(wallet, credentials)
  // Reads public state only.
  const { result } = await contract.methods.get_excluded_nationalities!(policyId).simulate({
    from: NO_FROM,
  })
  return (result as bigint[]).flatMap((packed) => (packed === 0n ? [] : [alpha3(Number(packed))]))
}

// The contract packs a code's three letters into 24 bits, first letter highest.
const alpha3 = (packed: number) =>
  String.fromCharCode((packed >> 16) & 0xff, (packed >> 8) & 0xff, packed & 0xff)
