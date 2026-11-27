/**
 * EIP-712 typed data for operator-signed registration terms (registration-fee.md): a signature
 * over `(nameHash, owner, fee, minDeposit, nonce, deadline)` that DEFINES the registration fee and
 * minimum deposit for one name — absent terms, the contract falls back to its immutable schedule.
 * `nonce` is single-use on-chain, a namespace separate from the domain-auth nonce.
 *
 * `@obsidion/l1-contracts` does not export a builder for this yet, so this is a local implementation —
 * but the type string, field order, and domain below are pinned byte-for-byte against the
 * RegistrationController contract's `SIGNED_TERMS_TYPEHASH` and its `EIP712("Oxide RegistrationController",
 * "1")` domain. That domain is the terms contract's own — NOT the registry's, which NameClaim
 * verifies against. Swap this for an oxide-exported builder once vendored; keep it byte-identical
 * until then — a mismatched typehash or domain makes every terms grant this issues unverifiable
 * on-chain.
 */

import type { Address, Hex, TypedDataDefinition } from "viem"

export type SignedTermsTypedDataArgs = {
  chainId: bigint | number
  registrationController: Address
  nameHash: Hex
  owner: Address
  fee: bigint
  minDeposit: bigint
  nonce: bigint
  deadline: bigint
}

const SIGNED_TERMS_TYPES = {
  SignedTerms: [
    { name: "nameHash", type: "bytes32" },
    { name: "owner", type: "address" },
    { name: "fee", type: "uint256" },
    { name: "minDeposit", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const
export type SignedTermsTypedData = TypedDataDefinition<typeof SIGNED_TERMS_TYPES, "SignedTerms">

/// The domainOwner signs this to set the fee + minimum deposit for `owner`'s `nameHash`.
export function buildSignedTermsTypedData(args: SignedTermsTypedDataArgs): SignedTermsTypedData {
  return {
    domain: {
      name: "Oxide RegistrationController",
      version: "1",
      chainId: args.chainId,
      verifyingContract: args.registrationController,
    },
    primaryType: "SignedTerms",
    types: SIGNED_TERMS_TYPES,
    message: {
      nameHash: args.nameHash,
      owner: args.owner,
      fee: args.fee,
      minDeposit: args.minDeposit,
      nonce: args.nonce,
      deadline: args.deadline,
    },
  }
}
