/**
 * Pins `buildSignedTermsTypedData` against `RegistrationController.sol`'s actual verification — the
 * digest it signs must byte-for-byte match what the contract's terms consumption recovers against,
 * or every terms grant this service issues is unverifiable on-chain.
 *
 * The check is independent of `buildSignedTermsTypedData`'s own use of viem's `hashTypedData`: it
 * reconstructs the EIP-712 digest by hand from the literal Solidity strings
 * (`SIGNED_TERMS_TYPEHASH` and the `EIP712("Oxide RegistrationController", "1")` domain), so a mistake
 * in the `types` field order/names would show up as a mismatch here even though `hashTypedData`
 * itself would happily hash the WRONG struct.
 */
import { describe, expect, it } from "vitest"
import {
  concat,
  encodeAbiParameters,
  hashTypedData,
  keccak256,
  parseAbiParameters,
  recoverTypedDataAddress,
  toBytes,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import type { Address, Hex } from "viem"

import { buildSignedTermsTypedData } from "../../src/services/domain/registrationTerms.js"

const CHAIN_ID = 11155111n
const TERMS_CONTRACT = "0x1234567890123456789012345678901234567890" as Address
const NAME_HASH = `0x${"ab".repeat(32)}` as Hex
const OWNER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address
const FEE = 1_000_000_000_000_000_000n
const MIN_DEPOSIT = 10_000_000_000_000_000_000n
const NONCE = 42n
const DEADLINE = 1_900_000_000n

// Copied verbatim from RegistrationController.sol's SIGNED_TERMS_TYPEHASH constant.
const CONTRACT_TYPE_STRING =
  "SignedTerms(bytes32 nameHash,address owner,uint256 fee,uint256 minDeposit,uint256 nonce,uint256 deadline)"
const EIP712_DOMAIN_TYPE_STRING =
  "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"

/** Hand-rolled EIP-712 digest, independent of viem's `hashTypedData` / our own `types` object. */
function expectedDigest(): Hex {
  const domainSeparator = keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, bytes32, bytes32, uint256, address"), [
      keccak256(toBytes(EIP712_DOMAIN_TYPE_STRING)),
      keccak256(toBytes("Oxide RegistrationController")),
      keccak256(toBytes("1")),
      CHAIN_ID,
      TERMS_CONTRACT,
    ]),
  )
  const structHash = keccak256(
    encodeAbiParameters(
      parseAbiParameters("bytes32, bytes32, address, uint256, uint256, uint256, uint256"),
      [
        keccak256(toBytes(CONTRACT_TYPE_STRING)),
        NAME_HASH,
        OWNER,
        FEE,
        MIN_DEPOSIT,
        NONCE,
        DEADLINE,
      ],
    ),
  )
  return keccak256(concat(["0x1901", domainSeparator, structHash]))
}

describe("buildSignedTermsTypedData — matches RegistrationController.sol", () => {
  const typedData = buildSignedTermsTypedData({
    chainId: CHAIN_ID,
    registrationController: TERMS_CONTRACT,
    nameHash: NAME_HASH,
    owner: OWNER,
    fee: FEE,
    minDeposit: MIN_DEPOSIT,
    nonce: NONCE,
    deadline: DEADLINE,
  })

  it("declares the SignedTerms fields in the exact order/types the contract's typehash uses", () => {
    expect(typedData.types.SignedTerms).toEqual([
      { name: "nameHash", type: "bytes32" },
      { name: "owner", type: "address" },
      { name: "fee", type: "uint256" },
      { name: "minDeposit", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ])
  })

  it("hashes to the same digest as a hand-rolled EIP-712 encoding of the literal contract strings", () => {
    expect(hashTypedData(typedData as never)).toBe(expectedDigest())
  })

  it("uses the terms contract as verifyingContract — its own EIP-712 domain, not the registry's", () => {
    expect(typedData.domain.verifyingContract).toBe(TERMS_CONTRACT)
    expect(typedData.domain.name).toBe("Oxide RegistrationController")
    expect(typedData.domain.version).toBe("1")
  })

  it("a signature over it recovers to the signer via the same typed-data path a verifier would use", async () => {
    const account = privateKeyToAccount(`0x${"11".repeat(32)}` as Hex)
    const signature = await account.signTypedData(typedData as never)
    const recovered = await recoverTypedDataAddress({ ...(typedData as never), signature })
    expect(recovered.toLowerCase()).toBe(account.address.toLowerCase())
  })
})
