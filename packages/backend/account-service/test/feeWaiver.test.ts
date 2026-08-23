/**
 * Pins `buildFeeWaiverTypedData` against `AccountRegistry.sol`'s actual verification (oxide PR
 * #504) — the digest it signs must byte-for-byte match what `_consumeFeeWaiverIfPresent` recovers
 * against, or every waiver this service issues is unverifiable on-chain.
 *
 * The check is independent of `buildFeeWaiverTypedData`'s own use of viem's `hashTypedData`: it
 * reconstructs the EIP-712 digest by hand from the literal Solidity strings
 * (`FEE_WAIVER_TYPEHASH` and the `EIP712("Oxide AccountRegistry", "1")` domain), so a mistake in the
 * `types` field order/names would show up as a mismatch here even though `hashTypedData` itself
 * would happily hash the WRONG struct.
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

import { buildFeeWaiverTypedData } from "../src/services/domain/feeWaiver.js"

const CHAIN_ID = 11155111n
const REGISTRY = "0x1234567890123456789012345678901234567890" as Address
const NAME_HASH = `0x${"ab".repeat(32)}` as Hex
const OWNER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address
const NONCE = 42n
const DEADLINE = 1_900_000_000n

// Copied verbatim from AccountRegistry.sol's FEE_WAIVER_TYPEHASH constant (oxide PR #504).
const CONTRACT_TYPE_STRING =
  "FeeWaiver(bytes32 nameHash,address owner,uint256 nonce,uint256 deadline)"
const EIP712_DOMAIN_TYPE_STRING =
  "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"

/** Hand-rolled EIP-712 digest, independent of viem's `hashTypedData` / our own `types` object. */
function expectedDigest(): Hex {
  const domainSeparator = keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, bytes32, bytes32, uint256, address"), [
      keccak256(toBytes(EIP712_DOMAIN_TYPE_STRING)),
      keccak256(toBytes("Oxide AccountRegistry")),
      keccak256(toBytes("1")),
      CHAIN_ID,
      REGISTRY,
    ]),
  )
  const structHash = keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, bytes32, address, uint256, uint256"), [
      keccak256(toBytes(CONTRACT_TYPE_STRING)),
      NAME_HASH,
      OWNER,
      NONCE,
      DEADLINE,
    ]),
  )
  return keccak256(concat(["0x1901", domainSeparator, structHash]))
}

describe("buildFeeWaiverTypedData — matches AccountRegistry.sol (oxide PR #504)", () => {
  const typedData = buildFeeWaiverTypedData({
    chainId: CHAIN_ID,
    accountRegistry: REGISTRY,
    nameHash: NAME_HASH,
    owner: OWNER,
    nonce: NONCE,
    deadline: DEADLINE,
  })

  it("declares the FeeWaiver fields in the exact order/types the contract's typehash uses", () => {
    expect(typedData.types.FeeWaiver).toEqual([
      { name: "nameHash", type: "bytes32" },
      { name: "owner", type: "address" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ])
  })

  it("hashes to the same digest as a hand-rolled EIP-712 encoding of the literal contract strings", () => {
    expect(hashTypedData(typedData as never)).toBe(expectedDigest())
  })

  it("uses the registry address as verifyingContract — AccountRegistry's _hashTypedDataV4 binds address(this)", () => {
    expect(typedData.domain.verifyingContract).toBe(REGISTRY)
    expect(typedData.domain.name).toBe("Oxide AccountRegistry")
    expect(typedData.domain.version).toBe("1")
  })

  it("a signature over it recovers to the signer via the same typed-data path a verifier would use", async () => {
    const account = privateKeyToAccount(`0x${"11".repeat(32)}` as Hex)
    const signature = await account.signTypedData(typedData as never)
    const recovered = await recoverTypedDataAddress({ ...(typedData as never), signature })
    expect(recovered.toLowerCase()).toBe(account.address.toLowerCase())
  })
})
