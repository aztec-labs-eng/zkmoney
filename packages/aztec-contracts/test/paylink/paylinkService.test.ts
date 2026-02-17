import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { PaylinkService } from "../../src/services/PaylinkService.js"
import { PaylinkStorageClient } from "../../src/services/PaylinkStorageClient.js"
import { Fr } from "@aztec/aztec.js/fields"
import { Buffer } from "buffer"
import { bytesToFields, EMAIL_LEN, stringToFixedByteArray } from "../../src/email/utils.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { DEFAULT_CONTRACTS, ZKPassportHelper } from "../../src/index.js"
import { getDiscloseParameterCommitment } from "@zkpassport/utils"
import { sha256 } from "@noble/hashes/sha2"

// Mock PaylinkStorageClient
vi.mock("../../src/services/PaylinkStorageClient.js", () => ({
  PaylinkStorageClient: vi.fn().mockImplementation(() => ({
    storePaylink: vi.fn().mockResolvedValue(undefined),
    fetchPaylink: vi.fn().mockResolvedValue(""),
    setBaseUrl: vi.fn(),
    getBaseUrl: vi.fn().mockReturnValue("http://localhost:5020"),
  })),
}))

describe("PaylinkService Encryption and URL Tests", () => {
  const mockPaylinkParams = {
    secret: Fr.fromString("0x123456"),
    initHash: Fr.fromString("0xabcdef"),
    txHash: "0xtxhash123",
    paylinkType: "email",
    amount: BigInt(1000000),
    ciphertext: [Fr.fromString("0x111"), Fr.fromString("0x222")],
    appAttest: "attestData",
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe("Encryption and Decryption", () => {
    it("should encrypt and decrypt paylink data successfully", async () => {
      const aesKey = Buffer.from("1234567890123456") // 16 bytes

      // Access private method via any casting for testing
      const PaylinkServiceAny = PaylinkService as any

      const encrypted = await PaylinkServiceAny.encryptPaylinkData(mockPaylinkParams, aesKey)

      expect(encrypted).toBeInstanceOf(Buffer)
      expect(encrypted.length).toBeGreaterThan(16) // At least IV + some encrypted data

      // Decrypt and verify
      const decrypted = await PaylinkServiceAny.decryptPaylinkData(encrypted, aesKey)

      expect(decrypted.secret.toString()).toBe(mockPaylinkParams.secret.toString())
      expect(decrypted.initHash.toString()).toBe(mockPaylinkParams.initHash.toString())
      expect(decrypted.txHash).toBe(mockPaylinkParams.txHash)
      expect(decrypted.paylinkType).toBe(mockPaylinkParams.paylinkType)
      expect(decrypted.amount).toBe(mockPaylinkParams.amount)
    })

    it("should fail decryption with wrong key", async () => {
      const correctKey = Buffer.from("1234567890123456")
      const wrongKey = Buffer.from("wrongkey12345678")

      const PaylinkServiceAny = PaylinkService as any

      const encrypted = await PaylinkServiceAny.encryptPaylinkData(mockPaylinkParams, correctKey)

      // Decryption with wrong key should throw or return garbage
      await expect(PaylinkServiceAny.decryptPaylinkData(encrypted, wrongKey)).rejects.toThrow()
    })

    it("should produce different ciphertext with same data and different keys", async () => {
      const key1 = Buffer.from("1234567890123456")
      const key2 = Buffer.from("6543210987654321")

      const PaylinkServiceAny = PaylinkService as any

      const encrypted1 = await PaylinkServiceAny.encryptPaylinkData(mockPaylinkParams, key1)
      const encrypted2 = await PaylinkServiceAny.encryptPaylinkData(mockPaylinkParams, key2)

      expect(encrypted1.toString("hex")).not.toBe(encrypted2.toString("hex"))
    })

    it("should produce different ciphertext on each encryption (different IV)", async () => {
      const key = Buffer.from("1234567890123456")

      const PaylinkServiceAny = PaylinkService as any

      const encrypted1 = await PaylinkServiceAny.encryptPaylinkData(mockPaylinkParams, key)
      const encrypted2 = await PaylinkServiceAny.encryptPaylinkData(mockPaylinkParams, key)

      // Different IVs should produce different ciphertexts
      expect(encrypted1.toString("hex")).not.toBe(encrypted2.toString("hex"))
    })
  })

  describe("Hash and Truncation", () => {
    it("should hash and truncate to 112 bits (14 bytes)", async () => {
      const testData = Buffer.from("test data for hashing")

      const PaylinkServiceAny = PaylinkService as any
      const hash = PaylinkServiceAny.hashAndTruncate(testData)

      // 14 bytes = 28 hex characters
      expect(hash).toHaveLength(28)
      expect(hash).toMatch(/^[0-9a-f]+$/)
    })

    it("should produce different hashes for different data", () => {
      const data1 = Buffer.from("data1")
      const data2 = Buffer.from("data2")

      const PaylinkServiceAny = PaylinkService as any
      const hash1 = PaylinkServiceAny.hashAndTruncate(data1)
      const hash2 = PaylinkServiceAny.hashAndTruncate(data2)

      expect(hash1).not.toBe(hash2)
    })

    it("should produce consistent hash for same data", () => {
      const data = Buffer.from("consistent data")

      const PaylinkServiceAny = PaylinkService as any
      const hash1 = PaylinkServiceAny.hashAndTruncate(data)
      const hash2 = PaylinkServiceAny.hashAndTruncate(data)

      expect(hash1).toBe(hash2)
    })
  })

  describe("Base58 Encoding (Placeholder)", () => {
    it("should encode and decode buffer correctly", () => {
      const testBuffer = Buffer.from("test data 123")

      const PaylinkServiceAny = PaylinkService as any
      const encoded = PaylinkServiceAny.toBase58(testBuffer)
      const decoded = PaylinkServiceAny.fromBase58(encoded)

      expect(decoded.toString()).toBe(testBuffer.toString())
    })

    it("should handle empty buffer", () => {
      const emptyBuffer = Buffer.from("")

      const PaylinkServiceAny = PaylinkService as any
      const encoded = PaylinkServiceAny.toBase58(emptyBuffer)
      const decoded = PaylinkServiceAny.fromBase58(encoded)

      expect(decoded.toString()).toBe(emptyBuffer.toString())
    })

    it("should handle binary data", () => {
      const binaryBuffer = Buffer.from([0x00, 0xff, 0x12, 0x34, 0xab, 0xcd])

      const PaylinkServiceAny = PaylinkService as any
      const encoded = PaylinkServiceAny.toBase58(binaryBuffer)
      const decoded = PaylinkServiceAny.fromBase58(encoded)

      expect(decoded).toEqual(binaryBuffer)
    })
  })

  describe("generatePaymentLink (mocked client)", () => {
    it("should generate payment link successfully", async () => {
      const mockClient = {
        storePaylink: vi.fn().mockResolvedValue(undefined),
        fetchPaylink: vi.fn(),
        setBaseUrl: vi.fn(),
        getBaseUrl: vi.fn(),
      }

      const service = new PaylinkService(
        null as any,
        null as any,
        null as any,
        null as any,
        mockClient as any,
      )

      const url = await service.generatePaymentLink(mockPaylinkParams)

      expect(url).toContain("claim.zk.money/")
      expect(url).toContain("#")

      // Verify client was called
      expect(mockClient.storePaylink).toHaveBeenCalledTimes(1)
      const storeCall = mockClient.storePaylink.mock.calls[0]
      expect(storeCall[0]).toBeTruthy() // hash
      expect(storeCall[1]).toBeTruthy() // encrypted data
    })

    it("should throw error when backend storage fails", async () => {
      const mockClient = {
        storePaylink: vi
          .fn()
          .mockRejectedValue(new Error("Failed to store paylink: Internal Server Error")),
        fetchPaylink: vi.fn(),
        setBaseUrl: vi.fn(),
        getBaseUrl: vi.fn(),
      }

      const service = new PaylinkService(
        null as any,
        null as any,
        null as any,
        null as any,
        mockClient as any,
      )

      await expect(service.generatePaymentLink(mockPaylinkParams)).rejects.toThrow(
        "Failed to store paylink",
      )
    })

    it("should include hash and AES key in URL", async () => {
      const mockClient = {
        storePaylink: vi.fn().mockResolvedValue(undefined),
        fetchPaylink: vi.fn(),
        setBaseUrl: vi.fn(),
        getBaseUrl: vi.fn(),
      }

      const service = new PaylinkService(
        null as any,
        null as any,
        null as any,
        null as any,
        mockClient as any,
      )
      const url = await service.generatePaymentLink(mockPaylinkParams)

      // URL format: claim.zk.money/{hash}#{aesKey}
      const parts = url.split("#")
      expect(parts).toHaveLength(2)
      expect(parts[0]).toContain("claim.zk.money/")
      expect(parts[1]).toBeTruthy() // AES key part
    })
  })

  describe("parsePaylinkUrl (mocked client)", () => {
    it("should parse and decrypt paylink URL successfully", async () => {
      const aesKey = Buffer.from("1234567890123456")
      const PaylinkServiceAny = PaylinkService as any

      // Create encrypted data
      const encrypted = await PaylinkServiceAny.encryptPaylinkData(mockPaylinkParams, aesKey)
      const hash = PaylinkServiceAny.hashAndTruncate(encrypted)
      const hashEncoded = PaylinkServiceAny.toBase58(Buffer.from(hash, "hex"))
      const keyEncoded = PaylinkServiceAny.toBase58(aesKey)

      const testUrl = `https://claim.zk.money/${hashEncoded}#${keyEncoded}`

      // Mock client response with encrypted data
      const mockClient = {
        storePaylink: vi.fn(),
        fetchPaylink: vi.fn().mockResolvedValue(encrypted.toString("base64")),
        setBaseUrl: vi.fn(),
        getBaseUrl: vi.fn(),
      }

      const decrypted = await PaylinkService.parsePaylinkUrl(testUrl, mockClient as any)

      expect(decrypted.secret.toString()).toBe(mockPaylinkParams.secret.toString())
      expect(decrypted.initHash.toString()).toBe(mockPaylinkParams.initHash.toString())
      expect(decrypted.txHash).toBe(mockPaylinkParams.txHash)
      expect(decrypted.paylinkType).toBe(mockPaylinkParams.paylinkType)
      expect(decrypted.amount).toBe(mockPaylinkParams.amount)
    })

    it("should throw error for invalid URL format", async () => {
      const invalidUrl = "https://claim.zk.money/invalid"

      await expect(PaylinkService.parsePaylinkUrl(invalidUrl)).rejects.toThrow(
        "Invalid paylink URL format",
      )
    })

    it("should throw error when fetch fails", async () => {
      const testUrl = "https://claim.zk.money/somehash#somekey"

      const mockClient = {
        storePaylink: vi.fn(),
        fetchPaylink: vi.fn().mockRejectedValue(new Error("Failed to fetch paylink: Not Found")),
        setBaseUrl: vi.fn(),
        getBaseUrl: vi.fn(),
      }

      await expect(PaylinkService.parsePaylinkUrl(testUrl, mockClient as any)).rejects.toThrow(
        "Failed to fetch paylink",
      )
    })

    it("should throw error on hash verification failure (tampering)", async () => {
      const aesKey = Buffer.from("1234567890123456")
      const PaylinkServiceAny = PaylinkService as any

      const encrypted = await PaylinkServiceAny.encryptPaylinkData(mockPaylinkParams, aesKey)
      const hash = PaylinkServiceAny.hashAndTruncate(encrypted)
      const hashEncoded = PaylinkServiceAny.toBase58(Buffer.from(hash, "hex"))
      const keyEncoded = PaylinkServiceAny.toBase58(aesKey)

      const testUrl = `https://claim.zk.money/${hashEncoded}#${keyEncoded}`

      // Return different encrypted data (tampered)
      const tamperedData = Buffer.from("tampered data")
      const mockClient = {
        storePaylink: vi.fn(),
        fetchPaylink: vi.fn().mockResolvedValue(tamperedData.toString("base64")),
        setBaseUrl: vi.fn(),
        getBaseUrl: vi.fn(),
      }

      await expect(PaylinkService.parsePaylinkUrl(testUrl, mockClient as any)).rejects.toThrow(
        "Hash verification failed",
      )
    })

    it("should handle URL with query parameters gracefully", async () => {
      const testUrl = "https://claim.zk.money/somehash?extra=param#somekey"

      const mockClient = {
        storePaylink: vi.fn(),
        fetchPaylink: vi.fn().mockRejectedValue(new Error("Failed to fetch paylink: Not Found")),
        setBaseUrl: vi.fn(),
        getBaseUrl: vi.fn(),
      }

      // Should still attempt to parse, even with query params
      await expect(PaylinkService.parsePaylinkUrl(testUrl, mockClient as any)).rejects.toThrow()
    })
  })

  describe("End-to-End: Generate and Parse", () => {
    it("should generate a URL and parse it back to original data", async () => {
      let capturedEncryptedData: string = ""

      // Mock client for both store and fetch
      const mockClient = {
        storePaylink: vi.fn().mockImplementation((hash: string, encryptedData: string) => {
          capturedEncryptedData = encryptedData
          return Promise.resolve()
        }),
        fetchPaylink: vi.fn().mockImplementation(() => {
          return Promise.resolve(capturedEncryptedData)
        }),
        setBaseUrl: vi.fn(),
        getBaseUrl: vi.fn(),
      }

      const service = new PaylinkService(
        null as any,
        null as any,
        null as any,
        null as any,
        mockClient as any,
      )

      // Generate URL
      const url = await service.generatePaymentLink(mockPaylinkParams)

      // Parse URL back
      const parsed = await PaylinkService.parsePaylinkUrl(url, mockClient as any)

      // Verify data matches
      expect(parsed.secret.toString()).toBe(mockPaylinkParams.secret.toString())
      expect(parsed.initHash.toString()).toBe(mockPaylinkParams.initHash.toString())
      expect(parsed.txHash).toBe(mockPaylinkParams.txHash)
      expect(parsed.paylinkType).toBe(mockPaylinkParams.paylinkType)
      expect(parsed.amount).toBe(mockPaylinkParams.amount)
    })
  })

  describe("Compute Commitment Hash", () => {
    let mockStorageClient: PaylinkStorageClient
    let service: PaylinkService

    beforeEach(() => {
      mockStorageClient = new PaylinkStorageClient()
      service = new PaylinkService(
        null as any,
        null as any,
        null as any,
        null as any,
        null as any,
        mockStorageClient,
      )
    })

    it("should compute the commitment hash for an email paylink", async () => {
      const input = { email: "test@example.com" }
      const commitmentHash = await service.computeCommitmentHash(
        DEFAULT_CONTRACTS.sendToEmail,
        input,
      )
      expect(commitmentHash).toBeDefined()

      // reconstruct the commitment by hand
      const emailBytes = stringToFixedByteArray(input.email, EMAIL_LEN)
      const emailFields = bytesToFields(emailBytes)
      const emailHash = poseidon2Hash(emailFields)
      expect(emailHash).toBe(commitmentHash)
    })

    // TODO: need to think of some failure cases here

    it("deals with name commitment", async () => {
      const input = { firstName: "John", lastName: "Smith" }
      const commitment = await service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input)
      expect(commitment).toBeDefined()

      // reconstruct the commitment by hand, see if they match
      const discloseMask = [
        0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      ]
      const disclosedBytes = [
        0, 0, 0, 0, 0, 83, 77, 73, 84, 72, 60, 60, 74, 79, 72, 78, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0,
      ]
      const firstName = "John"
      const lastName = "Smith"
      const name = ZKPassportHelper.formatName(firstName, lastName)

      expect(name.formattedName).toBe("SMITH<<JOHN")
      expect(name.discloseMask).toEqual(discloseMask)
      expect(name.disclosedBytes).toEqual(disclosedBytes)

      // calculate the param commitment, this is the namehash for the contract
      const paramCommitment = await getDiscloseParameterCommitment(
        name.discloseMask,
        name.disclosedBytes,
      )
      expect(paramCommitment).toBe(commitment)
    })

    // same for this, need to think of some failure cases here
    it.only("deals with twitter commitment", async () => {
      const input = { username: "niallinio" }
      const commitment = await service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input)
      expect(commitment).toBeDefined()

      // recreate
      // add quotes
      const quotedUsername = `"${input.username}"`
      const usernameBytes = Buffer.from(quotedUsername, "utf8")
      const usernameHash = sha256(usernameBytes)
      const usernameFr = Fr.fromBuffer(Buffer.from(usernameHash))
      expect(usernameFr.toString()).toBe(commitment.toString())
    })

    it.only("deals with twitter commitment with quotes", async () => {
      const input = { username: '"niallinio"' }
      const commitment = await service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input)
      expect(commitment).toBeDefined()

      // recreate
      const usernameBytes = Buffer.from(input.username, "utf8")
      const usernameHash = sha256(usernameBytes)
      const usernameFr = Fr.fromBuffer(Buffer.from(usernameHash))
      expect(usernameFr.toString()).toBe(commitment.toString())

      //deals with input as a string
      const input2 = "niallinio"
      const commitment2 = await service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input2)
      expect(commitment2.toString()).toBe(commitment.toString())

      const input3 = { username: "niallinio'" }
      const commitment3 = await service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input3)
      expect(commitment3.toString()).toBe(commitment.toString())
    })

    it.only("inserts non string input", async () => {
      const input = { username: 123 }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input as any),
      ).rejects.toThrow("Username must be a string")

      const input2 = { username: [1, 2, 3] }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input2 as any),
      ).rejects.toThrow("Username must be a string")

      const input3 = { username: { name: "John" } }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input3 as any),
      ).rejects.toThrow("Username must be a string")

      const input4 = { username: 19281938n }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input4 as any),
      ).rejects.toThrow("Username must be a string")
    })

    it.only("inserts empty string input", async () => {
      const input = { username: "" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input as any),
      ).rejects.toThrow("Username must not be empty")

      const input2 = { username: null }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input2 as any),
      ).rejects.toThrow("Username must be a string")

      const input3 = { username: undefined }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input3 as any),
      ).rejects.toThrow("Username must be a string")
    })

    // TODO: some cases for the twitter name hash and some failure cases
  })
})
