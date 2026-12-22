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
