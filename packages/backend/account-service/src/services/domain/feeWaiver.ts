/**
 * EIP-712 typed data for the campaign fee waiver (registration-fee.md Campaign; plan A5): an
 * operator signature over `(nameHash, owner)` plus a deadline, separate from the NameClaim because
 * a waiver flag cannot ride a struct ClaimFPC verifies in-circuit.
 *
 * `@oxide/l1-contracts` does not export this yet — the on-chain `register()` / waiver verification
 * (oxide Track A) hasn't landed and been vendored. This is a clean local implementation of the
 * digest the spec describes, reusing `buildNameClaimTypedData`'s exact domain shape on the
 * assumption that `register()` lands on the SAME `AccountRegistry` contract NameClaim already
 * verifies against (plan A2: "register() on AccountRegistry, not a fresh contract"), so one
 * verifying contract signs both structs. Swap this for an oxide-exported builder once A5 lands.
 */

import type { Address, Hex, TypedDataDefinition } from "viem"

export type FeeWaiverTypedDataArgs = {
  chainId: bigint | number
  accountRegistry: Address
  nameHash: Hex
  owner: Address
  deadline: bigint
}

const FEE_WAIVER_TYPES = {
  FeeWaiver: [
    { name: "nameHash", type: "bytes32" },
    { name: "owner", type: "address" },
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
      deadline: args.deadline,
    },
  }
}
