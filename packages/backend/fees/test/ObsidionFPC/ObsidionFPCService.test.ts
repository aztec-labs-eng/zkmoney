import { describe, it, expect, beforeAll } from "vitest"
import { ObsidionFPCService } from "../../src/ObsidionFPC/ObsidionFPCService.js"
import { ObsidionSigner } from "../../src/ObsidionFPC/ObsidionSigner.js"
import { StaticPriceProvider } from "../../src/quoteService/priceProvider.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

// Test private key (32 bytes)
const TEST_PRIVATE_KEY_BYTES = Buffer.from([
  0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
  0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
])

// Mock enrollment client
const mockEnrollmentClient = {
  getEnrollment: async (_userIdHash: string) => ({
    active: true,
    p256PubkeyX: "0x" + "aa".repeat(32),
    p256PubkeyY: "0x" + "bb".repeat(32),
    tpkMHash: "0x" + "cc".repeat(32),
    enrolledAt: BigInt(Date.now()),
    expiresAt: BigInt(Date.now() + 86400000),
  }),
  isEnrolled: async () => true,
} as any

describe("ObsidionFPCService — quote flow", () => {
  let signer: ObsidionSigner
  const fpcAddress = AztecAddress.fromBigInt(100n)
  const usdcAddress = AztecAddress.fromBigInt(200n)
  const userAddress = AztecAddress.fromBigInt(300n)

  beforeAll(() => {
    signer = new ObsidionSigner(TEST_PRIVATE_KEY_BYTES)
  })

  // Note: getQuote applies decimal scaling (10^12) to convert fee juice (18 decimals)
  // to accepted asset (6 decimals). Test inputs must be large enough for meaningful output.
  const SCALE = 10n ** 12n

  it("should compute 1:1 exchange rate with zero fee bips", async () => {
    const service = new ObsidionFPCService(
      signer,
      fpcAddress,
      new StaticPriceProvider(1n, 1n),
      0,
      300,
      mockEnrollmentClient,
    )

    const quote = await service.getQuote(userAddress, usdcAddress, 1000n * SCALE)

    expect(BigInt(quote.aaPaymentAmount)).toBe(1000n)
    expect(BigInt(quote.fjAmount)).toBe(1000n * SCALE)
  })

  it("should apply fee bips correctly", async () => {
    // 100 bips = 1%
    const service = new ObsidionFPCService(
      signer,
      fpcAddress,
      new StaticPriceProvider(1n, 1n),
      100,
      300,
      mockEnrollmentClient,
    )

    const quote = await service.getQuote(userAddress, usdcAddress, 10000n * SCALE)

    // 10000 * 1 * 10100 / (1 * 10000) = 10100
    expect(BigInt(quote.aaPaymentAmount)).toBe(10100n)
  })

  it("should apply exchange rate correctly", async () => {
    // 2:1 exchange rate (2 tokens per 1 fee juice)
    const service = new ObsidionFPCService(
      signer,
      fpcAddress,
      new StaticPriceProvider(2n, 1n),
      0,
      300,
      mockEnrollmentClient,
    )

    const quote = await service.getQuote(userAddress, usdcAddress, 1000n * SCALE)

    expect(BigInt(quote.aaPaymentAmount)).toBe(2000n)
  })

  it("should ceil division for fractional amounts", async () => {
    // Rate 1:3, so 10 fee juice units = ceil(10/3) = 4 tokens
    const service = new ObsidionFPCService(
      signer,
      fpcAddress,
      new StaticPriceProvider(1n, 3n),
      0,
      300,
      mockEnrollmentClient,
    )

    const quote = await service.getQuote(userAddress, usdcAddress, 10n * SCALE)

    expect(BigInt(quote.aaPaymentAmount)).toBe(4n)
  })

  it("should set validUntil in the future", async () => {
    const service = new ObsidionFPCService(
      signer,
      fpcAddress,
      new StaticPriceProvider(1n, 1n),
      0,
      300,
      mockEnrollmentClient,
    )

    const now = Math.floor(Date.now() / 1000)
    const quote = await service.getQuote(userAddress, usdcAddress, 1000n)

    expect(quote.validUntil).toBeGreaterThanOrEqual(now + 299)
    expect(quote.validUntil).toBeLessThanOrEqual(now + 301)
  })

  it("should return hex-encoded 128-char signature", async () => {
    const service = new ObsidionFPCService(
      signer,
      fpcAddress,
      new StaticPriceProvider(1n, 1n),
      0,
      300,
      mockEnrollmentClient,
    )

    const quote = await service.getQuote(userAddress, usdcAddress, 1000n)

    // 64 bytes = 128 hex chars
    expect(quote.signature.length).toBe(128)
    expect(/^[0-9a-f]+$/.test(quote.signature)).toBe(true)
  })

  it("should return correct accepted asset", async () => {
    const service = new ObsidionFPCService(
      signer,
      fpcAddress,
      new StaticPriceProvider(1n, 1n),
      0,
      300,
      mockEnrollmentClient,
    )

    const quote = await service.getQuote(userAddress, usdcAddress, 1000n)

    expect(quote.acceptedAsset).toBe(usdcAddress.toString())
  })

  it("should use custom validity seconds", async () => {
    const service = new ObsidionFPCService(
      signer,
      fpcAddress,
      new StaticPriceProvider(1n, 1n),
      0,
      600,
      mockEnrollmentClient,
    )

    const now = Math.floor(Date.now() / 1000)
    const quote = await service.getQuote(userAddress, usdcAddress, 1000n)

    expect(quote.validUntil).toBeGreaterThanOrEqual(now + 599)
    expect(quote.validUntil).toBeLessThanOrEqual(now + 601)
  })
})
