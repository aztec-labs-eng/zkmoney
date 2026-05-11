import { describe, expect, it } from "vitest"
import {
  ASSET_CONSTANTS,
  getLogoForSymbol,
  getPriceForSymbol,
  shortenAddress,
  shortenAddressSm,
  shortenTxHash,
  addContactSchema,
  validateAddress,
  validateAmount,
  validateEthereumAddress,
} from "../../src/utils"

const VALID_ADDRESS = "0x2b9d7dc8dea863ae525610940367c386cdbad3e4c693802e0d9cb5c0509e5380"
const INVALID_ADDRESS = "0x123"

describe("utilsUnitTests", () => {
  describe("validateAddress", () => {
    it("should validate address", () => {
      expect(validateAddress(VALID_ADDRESS)).toBe(true)
    })

    it("should NOT validate invalid address", () => {
      expect(validateAddress(INVALID_ADDRESS)).toBe(false)
    })
  })

  describe("validateAmount", () => {
    it("should validate amount", () => {
      expect(validateAmount("100")).toBe(true)
    })

    it("should NOT validate 0 amount", () => {
      expect(validateAmount("0")).toBe(false)
    })

    it("should NOT validate negative amount", () => {
      expect(validateAmount("-100")).toBe(false)
    })

    it("should NOT validate non-numeric amount", () => {
      expect(validateAmount("not-a-number")).toBe(false)
    })
  })

  describe("addContactSchema", () => {
    it("validates legacy contacts as Aztec L2 addresses", () => {
      expect(addContactSchema.parse({ name: "Alice", address: VALID_ADDRESS }).addressKind).toBe(
        undefined,
      )
    })

    it("validates Ethereum L1 contacts with wallet metadata", () => {
      const parsed = addContactSchema.parse({
        name: "Rainbow",
        address: "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01",
        addressKind: "ethereum-l1",
        l1Wallet: {
          provider: "rainbow",
          provenance: "deposit-attested",
        },
      })

      expect(parsed.addressKind).toBe("ethereum-l1")
      expect(validateEthereumAddress(parsed.address)).toBe(true)
    })

    it("rejects L1 contacts without wallet metadata", () => {
      expect(() =>
        addContactSchema.parse({
          name: "Rainbow",
          address: "0xAbCdEf0123456789aBcDeF0123456789aBcDeF01",
          addressKind: "ethereum-l1",
        }),
      ).toThrow(/L1 wallet metadata is required/)
    })
  })

  describe("shortenAddress", () => {
    it("should shorten address", () => {
      expect(shortenAddress(VALID_ADDRESS)).toBe("0x2b9d7dc8...c0509e5380")
    })
  })
  describe("shortenAddressSm", () => {
    it("should shorten address", () => {
      expect(shortenAddressSm(VALID_ADDRESS)).toBe("0x2b9d...5380")
    })
  })

  describe("shortenTxHash", () => {
    it("should shorten tx hash", () => {
      expect(shortenTxHash(VALID_ADDRESS)).toBe("0x2b9d7dc8...c0509e5380")
    })
  })

  describe("getLogoForSymbol", () => {
    it("should get logo for symbol", () => {
      expect(getLogoForSymbol("WETH")).toBe(ASSET_CONSTANTS.WETH.logo)
      expect(getLogoForSymbol("DAI")).toBe(ASSET_CONSTANTS.DAI.logo)
      expect(getLogoForSymbol("USDC")).toBe(ASSET_CONSTANTS.USDC.logo)
      expect(getLogoForSymbol("ANY")).toBe(ASSET_CONSTANTS.ANY.logo)
    })
  })

  describe("getPriceForSymbol", () => {
    it("should get price for symbol", () => {
      expect(getPriceForSymbol("WETH")).toBe(ASSET_CONSTANTS.WETH.price)
      expect(getPriceForSymbol("DAI")).toBe(ASSET_CONSTANTS.DAI.price)
      expect(getPriceForSymbol("USDC")).toBe(ASSET_CONSTANTS.USDC.price)
      expect(getPriceForSymbol("ANY")).toBe(ASSET_CONSTANTS.ANY.price)
    })
  })
})
