import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import {
  checkRateLimit,
  isValidEmail,
  isValidTxHash,
  isValidAztecAddress,
  isValidPaylink,
  validateContractExists,
  sanitizeEmail,
  clearRateLimitStore,
} from "../utils/mailHelper"

// Mock the AztecAddress
vi.mock("@aztec/stdlib/aztec-address", () => ({
  AztecAddress: {
    fromString: vi.fn((str: string) => ({ toString: () => str })),
  },
}))

describe("Mail Helper Functions", () => {
  describe("checkRateLimit", () => {
    beforeEach(() => {
      clearRateLimitStore()
    })

    it("should allow first request from IP", () => {
      const result = checkRateLimit("192.168.1.1")
      expect(result.isOk()).toBe(true)
    })

    it("should track multiple requests from same IP", () => {
      const ip = "192.168.1.1"

      // First few requests should succeed
      for (let i = 0; i < 5; i++) {
        const result = checkRateLimit(ip)
        expect(result.isOk()).toBe(true)
      }
    })

    it("should reject requests exceeding rate limit", () => {
      const ip = "192.168.1.1"

      // Make requests up to the limit (default is usually 10)
      for (let i = 0; i < 10; i++) {
        checkRateLimit(ip)
      }

      // Next request should fail
      const result = checkRateLimit(ip)
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toBe("Rate limit exceeded")
    })

    it("should allow requests from different IPs independently", () => {
      const result1 = checkRateLimit("192.168.1.1")
      const result2 = checkRateLimit("192.168.1.2")

      expect(result1.isOk()).toBe(true)
      expect(result2.isOk()).toBe(true)
    })
  })

  describe("isValidEmail", () => {
    it("should accept valid email addresses", () => {
      const validEmails = [
        "test@example.com",
        "user.name@example.com",
        "user+tag@example.co.uk",
        "test123@subdomain.example.com",
        "a@b.co",
      ]

      validEmails.forEach((email) => {
        const result = isValidEmail(email)
        expect(result.isOk()).toBe(true)
      })
    })

    it("should reject invalid email formats", () => {
      const invalidEmails = [
        "",
        "not-an-email",
        "@example.com",
        "user@",
        "user",
        "user@.com",
        "user@domain",
        "user @example.com",
        "user@exam ple.com",
      ]

      invalidEmails.forEach((email) => {
        const result = isValidEmail(email)
        expect(result.isErr()).toBe(true)
        expect(result._unsafeUnwrapErr()).toBe("Invalid email format")
      })
    })

    it("should reject emails with injection attempts", () => {
      const injectionEmails = [
        "test@example.com\nBcc: attacker@evil.com",
        "test@example.com\r\nTo: victim@target.com",
        "test@example.com\0",
      ]

      injectionEmails.forEach((email) => {
        const result = isValidEmail(email)
        expect(result.isErr()).toBe(true)
        expect(result._unsafeUnwrapErr()).toBe("Invalid email format")
      })
    })

    it("should reject emails that are too long", () => {
      const longEmail = "a".repeat(300) + "@example.com"
      const result = isValidEmail(longEmail)
      expect(result.isErr()).toBe(true)
    })

    it("should reject non-string values", () => {
      const result = isValidEmail(null as any)
      expect(result.isErr()).toBe(true)
    })
  })

  describe("isValidTxHash", () => {
    const VALID_TX_HASH = "0x" + "1".repeat(64)

    it("should accept valid transaction hash", () => {
      const result = isValidTxHash(VALID_TX_HASH)
      expect(result.isOk()).toBe(true)
    })

    it("should accept transaction hash with mixed case hex", () => {
      const txHash = "0x" + "aAbBcCdDeEfF0123456789".repeat(3).slice(0, 64)
      const result = isValidTxHash(txHash)
      expect(result.isOk()).toBe(true)
    })

    it("should reject transaction hash without 0x prefix", () => {
      const txHash = "1".repeat(64)
      const result = isValidTxHash(txHash)
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toBe("Invalid transaction hash format")
    })

    it("should reject transaction hash that is too short", () => {
      const txHash = "0x" + "1".repeat(63)
      const result = isValidTxHash(txHash)
      expect(result.isErr()).toBe(true)
    })

    it("should reject transaction hash that is too long", () => {
      const txHash = "0x" + "1".repeat(65)
      const result = isValidTxHash(txHash)
      expect(result.isErr()).toBe(true)
    })

    it("should reject transaction hash with invalid hex characters", () => {
      const txHash = "0x" + "z".repeat(64)
      const result = isValidTxHash(txHash)
      expect(result.isErr()).toBe(true)
    })

    it("should reject empty or non-string values", () => {
      expect(isValidTxHash("").isErr()).toBe(true)
      expect(isValidTxHash(null as any).isErr()).toBe(true)
      expect(isValidTxHash(undefined as any).isErr()).toBe(true)
    })
  })

  describe("isValidAztecAddress", () => {
    const VALID_ADDRESS = "0x" + "1".repeat(64)

    it("should accept valid Aztec address", () => {
      const result = isValidAztecAddress(VALID_ADDRESS)
      expect(result.isOk()).toBe(true)
    })

    it("should accept address with mixed case hex", () => {
      const address = "0x" + "aAbBcCdDeEfF0123456789".repeat(3).slice(0, 64)
      const result = isValidAztecAddress(address)
      expect(result.isOk()).toBe(true)
    })

    it("should reject address without 0x prefix", () => {
      const address = "1".repeat(64)
      const result = isValidAztecAddress(address)
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toBe("Invalid Aztec address format")
    })

    it("should reject address that is too short", () => {
      const address = "0x" + "1".repeat(63)
      const result = isValidAztecAddress(address)
      expect(result.isErr()).toBe(true)
    })

    it("should reject address that is too long", () => {
      const address = "0x" + "1".repeat(65)
      const result = isValidAztecAddress(address)
      expect(result.isErr()).toBe(true)
    })

    it("should reject address with invalid hex characters", () => {
      const address = "0x" + "g".repeat(64)
      const result = isValidAztecAddress(address)
      expect(result.isErr()).toBe(true)
    })

    it("should reject empty or non-string values", () => {
      expect(isValidAztecAddress("").isErr()).toBe(true)
      expect(isValidAztecAddress(null as any).isErr()).toBe(true)
      expect(isValidAztecAddress(undefined as any).isErr()).toBe(true)
    })
  })

  describe("isValidPaylink", () => {
    const VALID_HEX = "0x" + "a".repeat(64)

    it("should accept valid paylinks from allowed domains with all required params", () => {
      const validPaylinks = [
        `https://obsidion.xyz/email_payments?secret=${VALID_HEX}&partial=${VALID_HEX}&sender=${VALID_HEX}&token=${VALID_HEX}`,
        `https://www.obsidion.xyz/email_payments?secret=${VALID_HEX}&partial=${VALID_HEX}&sender=${VALID_HEX}&token=${VALID_HEX}`,
        `http://localhost:3000/email_payments?secret=${VALID_HEX}&partial=${VALID_HEX}&sender=${VALID_HEX}&token=${VALID_HEX}`,
        `http://127.0.0.1:8080/email_payments?secret=${VALID_HEX}&partial=${VALID_HEX}&sender=${VALID_HEX}&token=${VALID_HEX}`,
      ]

      validPaylinks.forEach((paylink) => {
        const result = isValidPaylink(paylink)
        expect(result.isOk()).toBe(true)
      })
    })

    it("should reject paylinks from disallowed domains", () => {
      const VALID_HEX = "0x" + "a".repeat(64)
      const invalidPaylinks = [
        `https://evil.com/email_payments?secret=${VALID_HEX}&partial=${VALID_HEX}&sender=${VALID_HEX}&token=${VALID_HEX}`,
        `https://malicious.xyz/email_payments?secret=${VALID_HEX}&partial=${VALID_HEX}&sender=${VALID_HEX}&token=${VALID_HEX}`,
        `https://example.com/email_payments?secret=${VALID_HEX}&partial=${VALID_HEX}&sender=${VALID_HEX}&token=${VALID_HEX}`,
      ]

      invalidPaylinks.forEach((paylink) => {
        const result = isValidPaylink(paylink)
        console.log(result)
        expect(result.isErr()).toBe(true)
        expect(result._unsafeUnwrapErr()).toBe("Invalid paylink URL or domain not allowed")
      })
    })

    it("should reject paylinks with wrong path", () => {
      const VALID_HEX = "0x" + "a".repeat(64)
      const invalidPaylinks = [
        `https://obsidion.xyz/wrong_path?secret=${VALID_HEX}&partial=${VALID_HEX}&sender=${VALID_HEX}&token=${VALID_HEX}`,
        `https://obsidion.xyz/?secret=${VALID_HEX}&partial=${VALID_HEX}&sender=${VALID_HEX}&token=${VALID_HEX}`,
        `https://obsidion.xyz/email?secret=${VALID_HEX}&partial=${VALID_HEX}&sender=${VALID_HEX}&token=${VALID_HEX}`,
      ]

      invalidPaylinks.forEach((paylink) => {
        const result = isValidPaylink(paylink)
        expect(result.isErr()).toBe(true)
        expect(result._unsafeUnwrapErr()).toBe("Invalid paylink path")
      })
    })

    it("should reject paylinks with missing query parameters", () => {
      const VALID_HEX = "0x" + "a".repeat(64)
      const invalidPaylinks = [
        `https://obsidion.xyz/email_payments?secret=${VALID_HEX}`, // missing partial, sender, token
        `https://obsidion.xyz/email_payments?secret=${VALID_HEX}&partial=${VALID_HEX}`, // missing sender, token
        `https://obsidion.xyz/email_payments?secret=${VALID_HEX}&partial=${VALID_HEX}&sender=${VALID_HEX}`, // missing token
        "https://obsidion.xyz/email_payments", // missing all params
      ]

      invalidPaylinks.forEach((paylink) => {
        const result = isValidPaylink(paylink)
        expect(result.isErr()).toBe(true)
        expect(result._unsafeUnwrapErr()).toBe("Paylink missing required parameters (secret, partial, sender, token)")
      })
    })

    it("should reject paylinks with invalid hex format in query params", () => {
      const invalidPaylinks = [
        "https://obsidion.xyz/email_payments?secret=invalid&partial=0xabc&sender=0xabc&token=0xabc",
        "https://obsidion.xyz/email_payments?secret=0xabc&partial=invalid&sender=0xabc&token=0xabc",
        `https://obsidion.xyz/email_payments?secret=${"0x" + "z".repeat(64)}&partial=0xabc&sender=0xabc&token=0xabc`,
      ]

      invalidPaylinks.forEach((paylink) => {
        const result = isValidPaylink(paylink)
        expect(result.isErr()).toBe(true)
        expect(result._unsafeUnwrapErr()).toBe("Paylink missing required parameters (secret, partial, sender, token)")
      })
    })

    it("should reject paylinks with invalid protocols", () => {
      const invalidPaylinks = [
        "javascript:alert('xss')",
        "data:text/html,<script>alert('xss')</script>",
        "file:///etc/passwd",
        "ftp://obsidion.xyz/file",
      ]

      invalidPaylinks.forEach((paylink) => {
        const result = isValidPaylink(paylink)
        expect(result.isErr()).toBe(true)
      })
    })

    it("should reject malformed URLs", () => {
      const invalidPaylinks = [
        "not-a-url",
        "htp://obsidion.xyz",
        "://obsidion.xyz",
        "",
      ]

      invalidPaylinks.forEach((paylink) => {
        const result = isValidPaylink(paylink)
        expect(result.isErr()).toBe(true)
      })
    })

    it("should reject paylinks that are too long", () => {
      const longPaylink = "https://obsidion.xyz/" + "a".repeat(10000)
      const result = isValidPaylink(longPaylink)
      expect(result.isErr()).toBe(true)
    })

    it("should reject non-string values", () => {
      expect(isValidPaylink(null as any).isErr()).toBe(true)
      expect(isValidPaylink(undefined as any).isErr()).toBe(true)
      expect(isValidPaylink({} as any).isErr()).toBe(true)
    })
  })

  describe("sanitizeEmail", () => {
    it("should remove newline characters", () => {
      const email = "test@example.com\nBcc: attacker@evil.com"
      const sanitized = sanitizeEmail(email)
      expect(sanitized).toBe("test@example.comBcc: attacker@evil.com")
    })

    it("should remove carriage return characters", () => {
      const email = "test@example.com\r\nTo: victim@target.com"
      const sanitized = sanitizeEmail(email)
      expect(sanitized).toBe("test@example.comTo: victim@target.com")
    })

    it("should remove null characters", () => {
      const email = "test@example.com\0malicious"
      const sanitized = sanitizeEmail(email)
      expect(sanitized).toBe("test@example.commalicious")
    })

    it("should trim whitespace", () => {
      const email = "  test@example.com  "
      const sanitized = sanitizeEmail(email)
      expect(sanitized).toBe("test@example.com")
    })

    it("should leave clean email unchanged", () => {
      const email = "test@example.com"
      const sanitized = sanitizeEmail(email)
      expect(sanitized).toBe(email)
    })
  })

  describe("validateContractExists", () => {
    const VALID_ADDRESS = "0x" + "1".repeat(64)
    const EXPECTED_ESCROW_CLASS_ID = "0x0ddf1c242bff5569ca9b18f6614a72695f4dae166cda4ad9b61b64af8b80ff28"
    const EXPECTED_TOKEN_CLASS_ID = "0x1d7e0214484f375fd04f15478f20c9274d7ac7d9c3e6ce4efa690743e31cf258"

    let mockAztecNode: any

    beforeEach(() => {
      mockAztecNode = {
        getContract: vi.fn(),
      }
    })

    it("should succeed for valid escrow contract", async () => {
      mockAztecNode.getContract.mockResolvedValue({
        currentContractClassId: { toString: () => EXPECTED_ESCROW_CLASS_ID },
      })

      const result = await validateContractExists(mockAztecNode, VALID_ADDRESS, "Escrow")
      expect(result.isOk()).toBe(true)
    })

    it("should succeed for valid token contract", async () => {
      mockAztecNode.getContract.mockResolvedValue({
        currentContractClassId: { toString: () => EXPECTED_TOKEN_CLASS_ID },
      })

      const result = await validateContractExists(mockAztecNode, VALID_ADDRESS, "Token")
      expect(result.isOk()).toBe(true)
    })

    it("should fail for invalid address format", async () => {
      const result = await validateContractExists(mockAztecNode, "invalid", "Escrow")
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toContain("Invalid Escrow address format")
    })

    it("should fail when contract not found", async () => {
      mockAztecNode.getContract.mockResolvedValue(null)

      const result = await validateContractExists(mockAztecNode, VALID_ADDRESS, "Escrow")
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toContain("Escrow contract not found")
    })

    it("should fail when contract has no class ID", async () => {
      mockAztecNode.getContract.mockResolvedValue({
        currentContractClassId: null,
      })

      const result = await validateContractExists(mockAztecNode, VALID_ADDRESS, "Escrow")
      console.log(result)
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr()).toContain("Escrow contract not found")
    })

    it("should fail on node error", async () => {
      mockAztecNode.getContract.mockRejectedValue(new Error("Node connection failed"))

      const result = await validateContractExists(mockAztecNode, VALID_ADDRESS, "Escrow")
      expect(result.isErr()).toBe(true)
    })

    describe("production mode", () => {
      let originalEnv: string | undefined

      beforeEach(() => {
        originalEnv = process.env.NODE_ENV
        process.env.NODE_ENV = "production"
      })

      afterEach(() => {
        process.env.NODE_ENV = originalEnv
      })

      it("should validate escrow class ID in production", async () => {
        mockAztecNode.getContract.mockResolvedValue({
          currentContractClassId: { toString: () => "0xinvalid" },
        })

        const result = await validateContractExists(mockAztecNode, VALID_ADDRESS, "Escrow")
        expect(result.isErr()).toBe(true)
        expect(result._unsafeUnwrapErr()).toBe("Escrow contract has invalid class ID")
      })

      it("should validate token class ID in production", async () => {
        mockAztecNode.getContract.mockResolvedValue({
          currentContractClassId: { toString: () => "0xinvalid" },
        })

        const result = await validateContractExists(mockAztecNode, VALID_ADDRESS, "Token")
        expect(result.isErr()).toBe(true)
        expect(result._unsafeUnwrapErr()).toBe("Token contract has invalid class ID")
      })
    })
  })
})
