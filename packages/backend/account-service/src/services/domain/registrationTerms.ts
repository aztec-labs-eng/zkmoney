/**
 * EIP-712 typed data for the campaign fee waiver (registration-fee.md Campaign; oxide PR #504): an
 * operator signature over `(nameHash, owner, nonce, deadline)`, separate from the NameClaim because
 * a waiver flag cannot ride a struct ClaimFPC verifies in-circuit. `nonce` is single-use on-chain
 * (`AccountRegistry.usedWaiverNonces`), a namespace separate from the domain-auth nonce.
 *
 * `@oxide/l1-contracts` does not export a builder for this yet (oxide PR #504 hasn't been vendored),
 * so this is a local implementation — but the type, field order, and domain below are pinned against
 * that PR's `AccountRegistry.sol` byte-for-byte (`FEE_WAIVER_TYPEHASH` and the `EIP712("Oxide
 * AccountRegistry", "1")` constructor, the same domain `NameClaim` verifies against on the same
 * contract). Swap this for an oxide-exported builder once vendored; keep it byte-identical until
 * then — a mismatched typehash or domain makes every waiver this issues unverifiable on-chain.
 */

import type { Address, Hex, TypedDataDefinition } from "viem"

export type FeeWaiverTypedDataArgs = {
  chainId: bigint | number
  accountRegistry: Address
  nameHash: Hex
  owner: Address
  nonce: bigint
  deadline: bigint
}

const FEE_WAIVER_TYPES = {
  FeeWaiver: [
    { name: "nameHash", type: "bytes32" },
    { name: "owner", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const
export type FeeWaiverTypedData = TypedDataDefinition<typeof FEE_WAIVER_TYPES, "FeeWaiver">

/// The domainOwner signs this to waive the registration fee for `owner`'s `nameHash`.
export function buildFeeWaiverTypedData(args: FeeWaiverTypedDataArgs): FeeWaiverTypedData {
  return {
    domain: {
      name: "Oxide AccountRegistry",
      version: "1",
      chainId: args.chainId,
      verifyingContract: args.accountRegistry,
    },
    primaryType: "FeeWaiver",
    types: FEE_WAIVER_TYPES,
    message: {
      nameHash: args.nameHash,
      owner: args.owner,
      nonce: args.nonce,
      deadline: args.deadline,
    },
  }
}
