import { describe, expect, it, vi } from "vitest"
import type { Address, PublicClient } from "viem"

import { isBundlerAllowlisted, paymasterSignerMatches, readPaymasterSigner } from "../src/preflight.js"

const PAYMASTER = "0x3333333333333333333333333333333333333333" as Address
const SIGNER = "0x4444444444444444444444444444444444444444" as Address
const BUNDLER = "0x5555555555555555555555555555555555555555" as Address

describe("readPaymasterSigner", () => {
  it("returns the paymaster's on-chain verifying signer", async () => {
    const readContract = vi.fn().mockResolvedValue(SIGNER)
    const client = { readContract } as unknown as PublicClient
    expect(await readPaymasterSigner(client, PAYMASTER)).toBe(SIGNER)
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: PAYMASTER, functionName: "signer" }),
    )
  })
})

describe("isBundlerAllowlisted", () => {
  it("reads the $allowedBundler mapping for the bundler EOA", async () => {
    const readContract = vi.fn().mockResolvedValue(true)
    const client = { readContract } as unknown as PublicClient
    expect(await isBundlerAllowlisted(client, PAYMASTER, BUNDLER)).toBe(true)
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: "$allowedBundler", args: [BUNDLER] }),
    )
  })

  it("returns false when the bundler is not allowlisted", async () => {
    const client = { readContract: vi.fn().mockResolvedValue(false) } as unknown as PublicClient
    expect(await isBundlerAllowlisted(client, PAYMASTER, BUNDLER)).toBe(false)
  })
})

describe("paymasterSignerMatches", () => {
  it("compares signer addresses case-insensitively", () => {
    expect(paymasterSignerMatches(SIGNER, SIGNER)).toBe(true)
    expect(paymasterSignerMatches(SIGNER.toUpperCase() as Address, SIGNER)).toBe(true)
    expect(paymasterSignerMatches(SIGNER, BUNDLER)).toBe(false)
  })
})
