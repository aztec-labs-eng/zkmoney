/**
 * An account's zkPassport credential for a verified bridge's policy, read from and issued by
 * Oxide's ZkPassportCredentials.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Capsule } from "@aztec-labs/stdlib/tx"
import { getZkPassportRegistryArtifact } from "@obsidion/contracts"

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

/** A zkPassport proof as the capsules `issue` reads: `getAztecVerifierParameters` of zkPassport's SDK. */
export interface CredentialProof {
  capsules: { slot: number; fields: string[] }[]
}

/** An `issue` call that is not sent, and the capsules its proof rides in. */
export interface CredentialIssueCall {
  /** The `innerCalls` of a sponsored batch. */
  innerCalls: FunctionCall[]
  /** The batch's `extraCapsules`. */
  capsules: Capsule[]
}

/**
 * The `issue` call that gives `account` a credential for `policyId`, for the wallet to send in a
 * transaction of its own. Sent `from: NO_FROM`, the transaction needs `account` in
 * `additionalScopes`, under which the contract reads the capsules and claims the passport. Registers
 * zkPassport's registry at `registry` first, as `issue` checks the proof against it.
 */
export async function buildCredentialIssue(
  wallet: ObsidionWallet,
  contracts: { credentials: AztecAddress; registry: AztecAddress },
  account: AztecAddress,
  policyId: number,
  proof: CredentialProof,
): Promise<CredentialIssueCall> {
  const [{ registerZKPassportRegistry, toAztecCapsules }, registryArtifact, contract] =
    await Promise.all([
      import("@zkpassport/aztec"),
      getZkPassportRegistryArtifact(),
      credentialsContract(wallet, contracts.credentials),
    ])
  await registerZKPassportRegistry(wallet, wallet.node, contracts.registry, registryArtifact)
  const { calls } = await contract.methods.issue!(account, policyId).request()
  return { innerCalls: calls, capsules: toAztecCapsules(proof, contracts.credentials, account) }
}
