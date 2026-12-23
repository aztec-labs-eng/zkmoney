/**
 * An account's zkPassport credential for the policy of the bridge's `verification`, read from and
 * issued by Oxide's ZkPassportCredentials.
 */
import type { Contract } from "@aztec-labs/aztec.js/contracts"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Capsule } from "@aztec-labs/stdlib/tx"
import { getZkPassportRegistryArtifact } from "@obsidion/contracts"

import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import {
  decodeRequirements,
  REQUIREMENTS_SCHEMA,
  type PolicyRequirements,
} from "./policyRequirements.js"
import { credentialsContract, policyEvaluatorContract } from "./verifiedContracts.js"

/** `issue`'s kind of proof: an ID that its issuer signed. */
const PROOF_KIND_GOVERNMENT_SIGNED = 1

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
  policyId: string,
): Promise<HeldCredential | null> {
  const contract = await credentialsContract(wallet, credentials)
  // Reads `owner`'s notes, so it runs in `owner`'s scope.
  const { result } = await contract.methods.held_until!(owner, BigInt(policyId)).simulate({
    from: owner,
  })
  const validUntil = Number(result)
  return validUntil === 0 ? null : { validUntil }
}

/** A credentials policy, as a proof request for it needs it. */
export interface CredentialPolicy {
  /** The L2 ZkPassportCredentials contract. */
  credentials: string
  /** The policy's ID, as a decimal string. */
  policyId: string
  /** The version of the policy's terms that `requirements` belongs to. */
  termsVersion: number
  /** The zkPassport scope a proof for the policy must carry. */
  scope: string
  /**
   * The policy allows one account per passport, for good. Only then must a proof carry an
   * identifier of the passport; otherwise it must carry none.
   */
  enforceUniqueness: boolean
  requirements: PolicyRequirements
}

export type CredentialPolicyUnusableReason = "paused" | "retired" | "unknown-schema"

/** No proof can get a credential for the policy now. A new scan does not help. */
export class CredentialPolicyUnusableError extends Error {
  constructor(readonly reason: CredentialPolicyUnusableReason, message: string) {
    super(message)
    this.name = "CredentialPolicyUnusableError"
  }
}

/**
 * What a proof for `policyId` must carry and show. Reads public state only, as `account`: a public
 * read needs a sender. Throws {@link CredentialPolicyUnusableError} when `issue` would refuse every
 * proof, so the user scans no ID for nothing.
 */
export async function readCredentialPolicy(
  wallet: ObsidionWallet,
  credentials: AztecAddress,
  policyId: string,
  account: AztecAddress,
): Promise<CredentialPolicy> {
  const contract = await credentialsContract(wallet, credentials)
  const id = BigInt(policyId)
  const [policy, { result: scope }, { result: paused }] = await Promise.all([
    currentPolicy(contract, id, account),
    contract.methods.policy_scope!(id).simulate({ from: account }),
    contract.methods.paused!().simulate({ from: account }),
  ])
  const { evaluator, termsVersion, retired, enforceUniqueness } = policy
  if (paused) throw new CredentialPolicyUnusableError("paused", `${credentials} is paused`)
  if (retired) throw new CredentialPolicyUnusableError("retired", `policy ${policyId} is retired`)
  const evaluatorContract = await policyEvaluatorContract(wallet, evaluator)
  const [{ result: schema }, { result: words }] = await Promise.all([
    evaluatorContract.methods.schema_version!().simulate({ from: account }),
    contract.methods.get_requirements!(id, termsVersion).simulate({ from: account }),
  ])
  if (Number(schema) !== REQUIREMENTS_SCHEMA)
    throw new CredentialPolicyUnusableError(
      "unknown-schema",
      `unknown policy requirements schema ${schema}`,
    )
  return {
    credentials: credentials.toString(),
    policyId,
    termsVersion,
    scope,
    enforceUniqueness,
    requirements: decodeRequirements(words as bigint[]),
  }
}

/** `policyId` as it is now: its terms, its one-account rule, and whether it is retired. */
async function currentPolicy(contract: Contract, policyId: bigint, account: AztecAddress) {
  const { result } = await contract.methods.get_policy!(policyId).simulate({ from: account })
  const { config, status, terms } = result as {
    config: { enforce_uniqueness: boolean }
    status: { terms_version: bigint | number; retired_at: bigint | number }
    terms: { evaluator: AztecAddress }
  }
  return {
    evaluator: terms.evaluator,
    termsVersion: Number(status.terms_version),
    retired: Number(status.retired_at) !== 0,
    enforceUniqueness: config.enforce_uniqueness,
  }
}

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
 * `additionalScopes`, under which the policy's evaluator reads the capsules and the credentials
 * contract claims the passport. Registers the evaluator, and zkPassport's registry on the wallet's
 * network, first: `issue` calls the one, which checks the proof against the other.
 */
export async function buildCredentialIssue(
  wallet: ObsidionWallet,
  credentials: AztecAddress,
  account: AztecAddress,
  policyId: string,
  proof: CredentialProof,
): Promise<CredentialIssueCall> {
  const [{ registerDefaultZKPassportRegistry, toAztecCapsules }, registryArtifact, contract] =
    await Promise.all([
      import("@zkpassport/aztec"),
      getZkPassportRegistryArtifact(),
      credentialsContract(wallet, credentials),
    ])
  const id = BigInt(policyId)
  const { evaluator } = await currentPolicy(contract, id, account)
  await Promise.all([
    policyEvaluatorContract(wallet, evaluator),
    registerDefaultZKPassportRegistry(wallet, wallet.node, registryArtifact),
  ])
  const { calls } = await contract.methods.issue!(
    account,
    id,
    PROOF_KIND_GOVERNMENT_SIGNED,
  ).request()
  return { innerCalls: calls, capsules: toAztecCapsules(proof, evaluator, account) }
}
