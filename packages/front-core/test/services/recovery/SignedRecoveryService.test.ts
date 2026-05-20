/**
 * Unit tests for SignedRecoveryService.
 *
 * Pure-function tests — no chain, no DB. Cross-check the produced digest
 * against the canonical `recoverTypedDataHash` helper in @obsidion/l1-bridge
 * and verify the derived `recoveryAddress` matches the deterministic
 * address the gateway would compute for the same `(baseRecoveryPublicKey,
 * resolutionNonce)`.
 */

import { describe, it, expect } from "vitest"

import {
  RECOVER_ETH_ASSET,
  deriveBaseRecoveryKeys,
  recoverTypedDataHash,
  generateDeterministicRecoveryAddress,
} from "@obsidion/l1-bridge"

import { SignedRecoveryService } from "../../../src/core/services/recovery/SignedRecoveryService"

// ── Fixtures ─────────────────────────────────────────────────────────────────

const USER_SECRET =
  0xdeadbeefcafebabedeadbeefcafebabedeadbeefcafebabedeadbeefcafebaben
const baseKeys = deriveBaseRecoveryKeys(USER_SECRET)

const CONTRACT_ADDRESS = "0x1111111111111111111111111111111111111111" as const
const TOKEN_ASSET = "0x2222222222222222222222222222222222222222" as const
const DESTINATION = "0x3333333333333333333333333333333333333333" as const
const CHAIN_ID = 31337n

// ── Tests ────────────────────────────────────────────────────────────────────

describe("SignedRecoveryService", () => {
  it("re-exports RECOVER_ETH_ASSET as the static ETH_ASSET sentinel", () => {
    // Reference the import to keep tree-shakers honest; the canonical
    // constant lives in l1-bridge and the service mirrors it for callers
    // that don't want to depend on l1-bridge directly.
    expect(SignedRecoveryService.ETH_ASSET).toBe(RECOVER_ETH_ASSET)
  })

  it("produces a digest matching recoverTypedDataHash (ERC20)", () => {
    const svc = new SignedRecoveryService()
    const result = svc.signForDeposit({
      baseRecoveryPrivateKey: baseKeys.baseRecoveryPrivateKey,
      resolutionNonce: 7n,
      contractAddress: CONTRACT_ADDRESS,
      chainId: CHAIN_ID,
      asset: TOKEN_ASSET,
      amount: 1_000_000n,
      destination: DESTINATION,
      expectedNonce: 1n,
    })

    const canonicalDigest = recoverTypedDataHash({
      contractAddress: CONTRACT_ADDRESS,
      chainId: CHAIN_ID,
      asset: TOKEN_ASSET,
      amount: 1_000_000n,
      destination: DESTINATION,
      expectedNonce: 1n,
    })

    expect(result.digest.toLowerCase()).toBe(canonicalDigest.toLowerCase())
  })

  it("produces a digest matching recoverTypedDataHash (ETH)", () => {
    const svc = new SignedRecoveryService()
    const result = svc.signForDeposit({
      baseRecoveryPrivateKey: baseKeys.baseRecoveryPrivateKey,
      resolutionNonce: 0n,
      contractAddress: CONTRACT_ADDRESS,
      chainId: CHAIN_ID,
      asset: SignedRecoveryService.ETH_ASSET,
      amount: 10n ** 18n,
      destination: DESTINATION,
      expectedNonce: 1n,
    })

    const canonicalDigest = recoverTypedDataHash({
      contractAddress: CONTRACT_ADDRESS,
      chainId: CHAIN_ID,
      asset: RECOVER_ETH_ASSET,
      amount: 10n ** 18n,
      destination: DESTINATION,
      expectedNonce: 1n,
    })

    expect(result.digest.toLowerCase()).toBe(canonicalDigest.toLowerCase())
  })

  it("derives recoveryAddress that matches the gateway's deterministic derivation", () => {
    const resolutionNonce = 42n
    const svc = new SignedRecoveryService()
    const result = svc.signForDeposit({
      baseRecoveryPrivateKey: baseKeys.baseRecoveryPrivateKey,
      resolutionNonce,
      contractAddress: CONTRACT_ADDRESS,
      chainId: CHAIN_ID,
      asset: TOKEN_ASSET,
      amount: 1n,
      destination: DESTINATION,
      expectedNonce: 1n,
    })

    const expected = generateDeterministicRecoveryAddress(
      baseKeys.baseRecoveryPublicKey,
      resolutionNonce,
    )

    expect(result.recoveryAddress.toLowerCase()).toBe(expected.toLowerCase())
  })

  it("returns a 65-byte hex signature", () => {
    const svc = new SignedRecoveryService()
    const result = svc.signForDeposit({
      baseRecoveryPrivateKey: baseKeys.baseRecoveryPrivateKey,
      resolutionNonce: 1n,
      contractAddress: CONTRACT_ADDRESS,
      chainId: CHAIN_ID,
      asset: TOKEN_ASSET,
      amount: 1n,
      destination: DESTINATION,
      expectedNonce: 1n,
    })

    // 0x + 130 hex chars = 65 bytes (r || s || v)
    expect(result.signature).toMatch(/^0x[a-fA-F0-9]{130}$/)
    // v byte ∈ {27, 28}
    const v = parseInt(result.signature.slice(-2), 16)
    expect([27, 28]).toContain(v)
  })

  it("echoes the signed (asset, amount, destination, expectedNonce) tuple", () => {
    const svc = new SignedRecoveryService()
    const result = svc.signForDeposit({
      baseRecoveryPrivateKey: baseKeys.baseRecoveryPrivateKey,
      resolutionNonce: 1n,
      contractAddress: CONTRACT_ADDRESS,
      chainId: CHAIN_ID,
      asset: TOKEN_ASSET,
      amount: 12345n,
      destination: DESTINATION,
      expectedNonce: 3n,
    })

    expect(result.message).toEqual({
      asset: TOKEN_ASSET,
      amount: 12345n,
      destination: DESTINATION,
      expectedNonce: 3n,
    })
  })

  it("rejects expectedNonce < 1 (constructor sweep consumes 0)", () => {
    const svc = new SignedRecoveryService()
    expect(() =>
      svc.signForDeposit({
        baseRecoveryPrivateKey: baseKeys.baseRecoveryPrivateKey,
        resolutionNonce: 1n,
        contractAddress: CONTRACT_ADDRESS,
        chainId: CHAIN_ID,
        asset: TOKEN_ASSET,
        amount: 1n,
        destination: DESTINATION,
        expectedNonce: 0n,
      }),
    ).toThrow(/expectedNonce/)
  })

  it("rejects negative amount", () => {
    const svc = new SignedRecoveryService()
    expect(() =>
      svc.signForDeposit({
        baseRecoveryPrivateKey: baseKeys.baseRecoveryPrivateKey,
        resolutionNonce: 1n,
        contractAddress: CONTRACT_ADDRESS,
        chainId: CHAIN_ID,
        asset: TOKEN_ASSET,
        amount: -1n,
        destination: DESTINATION,
        expectedNonce: 1n,
      }),
    ).toThrow(/non-negative/)
  })
})
