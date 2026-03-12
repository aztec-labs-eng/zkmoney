import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { PaylinkInitParams, PaylinkService } from "../../src/services/PaylinkService.js"
import { PaylinkStorageClient } from "../../src/services/paylink/PaylinkStorageClient.js"
import { Fr } from "@aztec/aztec.js/fields"
import { Buffer } from "buffer"
import { bytesToFields, EMAIL_LEN, stringToFixedByteArray } from "../../src/email/utils.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { DEFAULT_CONTRACTS, hashAndTruncate, ZKPassportHelper } from "../../src/index.js"
import { getDiscloseParameterCommitment } from "@zkpassport/utils"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { getHardcodedArtifact } from "../../src/services/contractService/utils.js"

// Mock PaylinkStorageClient
vi.mock("../../src/services/paylink/PaylinkStorageClient.js", () => ({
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
    // Re-apply default mock after clearAllMocks resets it
    vi.mocked(PaylinkStorageClient).mockImplementation(() => ({
      storePaylink: vi.fn().mockResolvedValue(undefined),
      fetchPaylink: vi.fn().mockResolvedValue(""),
      setBaseUrl: vi.fn(),
      getBaseUrl: vi.fn().mockReturnValue("http://localhost:5020"),
    }))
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

  describe("generatePaymentLink (mocked client)", () => {
    it("should generate payment link successfully", async () => {
      const service = new PaylinkService(
        null as any,
        null as any,
        null as any,
        null as any,
      )

      const url = await service.generatePaymentLink(mockPaylinkParams)

      expect(url).toContain("claim.zk.money/")
      expect(url).toContain("#")

      // Verify client was called (via module-level mock)
      const mockInstance = vi.mocked(PaylinkStorageClient).mock.results[0]!.value
      expect(mockInstance.storePaylink).toHaveBeenCalledTimes(1)
      const storeCall = mockInstance.storePaylink.mock.calls[0]
      expect(storeCall[0]).toBeTruthy() // hash
      expect(storeCall[1]).toBeTruthy() // encrypted data
    })

    it("should throw error when backend storage fails", async () => {
      vi.mocked(PaylinkStorageClient).mockImplementationOnce(() => ({
        storePaylink: vi
          .fn()
          .mockRejectedValue(new Error("Failed to store paylink: Internal Server Error")),
        fetchPaylink: vi.fn(),
        setBaseUrl: vi.fn(),
        getBaseUrl: vi.fn().mockReturnValue("http://localhost:5020"),
      }))

      const service = new PaylinkService(
        null as any,
        null as any,
        null as any,
        null as any,
      )

      await expect(service.generatePaymentLink(mockPaylinkParams)).rejects.toThrow(
        "Failed to store paylink",
      )
    })

    it("should include hash and AES key in URL", async () => {
      const service = new PaylinkService(
        null as any,
        null as any,
        null as any,
        null as any,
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
      const hash = hashAndTruncate(encrypted)
      const hashEncoded = Buffer.from(hash, "hex").toString("base64")
      const keyEncoded = aesKey.toString("base64")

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
      const hash = hashAndTruncate(encrypted)
      const hashEncoded = Buffer.from(hash, "hex").toString("base64")
      const keyEncoded = aesKey.toString("base64")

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

      // Mock client for both store and fetch (round-trip capture)
      const roundTripClient = {
        storePaylink: vi.fn().mockImplementation((hash: string, encryptedData: string) => {
          capturedEncryptedData = encryptedData
          return Promise.resolve()
        }),
        fetchPaylink: vi.fn().mockImplementation(() => {
          return Promise.resolve(capturedEncryptedData)
        }),
        setBaseUrl: vi.fn(),
        getBaseUrl: vi.fn().mockReturnValue("http://localhost:5020"),
      }

      vi.mocked(PaylinkStorageClient).mockImplementationOnce(() => roundTripClient as any)

      const service = new PaylinkService(
        null as any,
        null as any,
        null as any,
        null as any,
      )

      // Generate URL
      const url = await service.generatePaymentLink(mockPaylinkParams)

      // Parse URL back (static method accepts its own storageClient param)
      const parsed = await PaylinkService.parsePaylinkUrl(url, roundTripClient as any)

      // Verify data matches
      expect(parsed.secret.toString()).toBe(mockPaylinkParams.secret.toString())
      expect(parsed.initHash.toString()).toBe(mockPaylinkParams.initHash.toString())
      expect(parsed.txHash).toBe(mockPaylinkParams.txHash)
      expect(parsed.paylinkType).toBe(mockPaylinkParams.paylinkType)
      expect(parsed.amount).toBe(mockPaylinkParams.amount)
    })
  })

  describe("Compute Commitment Hash", () => {
    let service: PaylinkService

    beforeEach(() => {
      service = new PaylinkService(
        null as any,
        null as any,
        null as any,
        null as any,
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

    it("should reject non-string email input", async () => {
      const input1 = { email: 123 }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, input1 as any),
      ).rejects.toThrow("Email must be a string")

      const input2 = { email: [1, 2, 3] }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, input2 as any),
      ).rejects.toThrow("Email must be a string")

      const input3 = { email: { name: "John" } }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, input3 as any),
      ).rejects.toThrow("Email must be a string")

      const input4 = { email: null }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, input4 as any),
      ).rejects.toThrow("Email must be a string")

      const input5 = { email: undefined }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, input5 as any),
      ).rejects.toThrow("Email must be a string")
    })

    it("should reject empty email input", async () => {
      const input1 = { email: "" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, input1),
      ).rejects.toThrow("Email must not be empty")

      const input2 = { email: "   " }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, input2),
      ).rejects.toThrow("Email must not be empty")
    })

    it("should reject invalid email format", async () => {
      const input1 = { email: "notanemail" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, input1),
      ).rejects.toThrow("Email must be valid")

      const input2 = { email: "@example.com" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, input2),
      ).rejects.toThrow("Email must have characters before @")

      const input3 = { email: "test@" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, input3),
      ).rejects.toThrow("Email must have characters after @")
    })

    it("should reject email that exceeds byte length", async () => {
      // Create an email that's longer than 64 bytes
      const longEmail = "a".repeat(60) + "@example.com" // This will exceed 64 bytes
      const input = { email: longEmail }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, input),
      ).rejects.toThrow("exceeds 64 byte limit")
    })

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

    it("should reject non-string firstName input", async () => {
      const input1 = { firstName: 123, lastName: "Smith" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input1 as any),
      ).rejects.toThrow("firstName must be a string")

      const input2 = { firstName: null, lastName: "Smith" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input2 as any),
      ).rejects.toThrow("firstName must be a string")

      const input3 = { firstName: undefined, lastName: "Smith" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input3 as any),
      ).rejects.toThrow("firstName must be a string")

      const input4 = { firstName: ["John"], lastName: "Smith" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input4 as any),
      ).rejects.toThrow("firstName must be a string")
    })

    it("should reject non-string lastName input", async () => {
      const input1 = { firstName: "John", lastName: 456 }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input1 as any),
      ).rejects.toThrow("lastName must be a string")

      const input2 = { firstName: "John", lastName: null }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input2 as any),
      ).rejects.toThrow("lastName must be a string")

      const input3 = { firstName: "John", lastName: {} }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input3 as any),
      ).rejects.toThrow("lastName must be a string")
    })

    it("should reject empty name inputs", async () => {
      const input1 = { firstName: "", lastName: "Smith" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input1),
      ).rejects.toThrow("firstName must not be empty")

      const input2 = { firstName: "   ", lastName: "Smith" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input2),
      ).rejects.toThrow("firstName must not be empty")

      const input3 = { firstName: "John", lastName: "" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input3),
      ).rejects.toThrow("lastName must not be empty")

      const input4 = { firstName: "John", lastName: "   " }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input4),
      ).rejects.toThrow("lastName must not be empty")
    })

    it("should reject invalid name input types", async () => {
      const input1 = "John Smith"
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input1 as any),
      ).rejects.toThrow("Name input must be an object")

      const input2 = 123
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input2 as any),
      ).rejects.toThrow("Name input must be an object")

      const input3 = ["John", "Smith"]
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input3 as any),
      ).rejects.toThrow("Name input must be an object")

      const input4 = null
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input4 as any),
      ).rejects.toThrow("Name input must be an object")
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
      const usernameFr = Fr.fromBufferReduce(Buffer.from(usernameHash))
      expect(usernameFr.toString()).toBe(commitment.toString())
    })

    it("deals with twitter commitment with quotes", async () => {
      const input = { username: '"niallinio"' }
      const commitment = await service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input)
      expect(commitment).toBeDefined()

      // recreate
      const usernameBytes = Buffer.from(input.username, "utf8")
      const usernameHash = sha256(usernameBytes)
      const usernameFr = Fr.fromBufferReduce(Buffer.from(usernameHash))
      expect(usernameFr.toString()).toBe(commitment.toString())

      //deals with input as a string
      const input2 = "niallinio"
      const commitment2 = await service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input2)
      expect(commitment2.toString()).toBe(commitment.toString())

      const input3 = { username: "niallinio'" }
      const commitment3 = await service.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input3)
      expect(commitment3.toString()).toBe(commitment.toString())
    })

    it("inserts non string input", async () => {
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

    it("inserts empty string input", async () => {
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

  describe("Getting contract name for type", () => {
    let service: PaylinkService

    beforeEach(() => {
      service = new PaylinkService(
        null as any,
        null as any,
        null as any,
        null as any,
      )
    })

    it("should get correct name for email paylink", async () => {
      const name = service.getContractNameForType(DEFAULT_CONTRACTS.sendToEmail)
      expect(name).toBe(DEFAULT_CONTRACTS.sendToEmail)

      const name2 = service.getContractNameForType(DEFAULT_CONTRACTS.zkpEscrow)
      expect(name2).toBe(DEFAULT_CONTRACTS.zkpEscrow)

      const name3 = service.getContractNameForType(DEFAULT_CONTRACTS.twitterTLS)
      expect(name3).toBe(DEFAULT_CONTRACTS.twitterTLS)
    })

    it("should throw error for unsupported paylink type", () => {
      expect(() => service.getContractNameForType("unsupported" as any)).toThrow(
        "Unsupported paylink type: unsupported",
      )
    })

    it("should throw error for unsupported paylink type", () => {
      expect(() => service.getContractNameForType(DEFAULT_CONTRACTS.autoShielder)).toThrow(
        "Unsupported paylink type: autoShielder",
      )
    })
  })

  describe("Getting constructor arguments for type", async () => {
    let service: PaylinkService
    let mockEmailInput: PaylinkInitParams

    mockEmailInput = {
      amount: BigInt(1000000),
      hash: Fr.random(),
      token: await AztecAddress.random(),
      from_claimable: BigInt(1718582400),
      until_claimable: BigInt(1718582400) + BigInt(86400),
      registry_address: await AztecAddress.random(),
    }

    beforeEach(() => {
      service = new PaylinkService(
        null as any,
        null as any,
        null as any,
        null as any,
      )
    })

    it("should get correct constructor arguments for email paylink", async () => {
      const args = service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, mockEmailInput)
      expect(args).toEqual([
        mockEmailInput.amount,
        mockEmailInput.hash,
        mockEmailInput.token,
        mockEmailInput.registry_address,
        mockEmailInput.from_claimable,
        mockEmailInput.until_claimable,
      ])
    })

    it("should reject non-bigint amount", () => {
      const invalidInput = {
        ...mockEmailInput,
        amount: "1000000" as any,
      }
      expect(() => service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput)).toThrow(
        "amount must be a bigint",
      )

      const invalidInput2 = {
        ...mockEmailInput,
        amount: 1000000 as any,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput2),
      ).toThrow("amount must be a bigint")
    })

    it("should reject zero or negative amount", () => {
      const invalidInput = {
        ...mockEmailInput,
        amount: 0n,
      }
      expect(() => service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput)).toThrow(
        "amount must be greater than 0",
      )

      const invalidInput2 = {
        ...mockEmailInput,
        amount: -100n,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput2),
      ).toThrow("amount must be greater than 0")
    })

    it("should reject missing hash", () => {
      const invalidInput = {
        ...mockEmailInput,
        hash: null as any,
      }
      expect(() => service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput)).toThrow(
        "hash must be provided",
      )

      const invalidInput2 = {
        ...mockEmailInput,
        hash: undefined as any,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput2),
      ).toThrow("hash must be provided")
    })

    it("should reject missing token", () => {
      const invalidInput = {
        ...mockEmailInput,
        token: null as any,
      }
      expect(() => service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput)).toThrow(
        "token must be provided",
      )
    })

    it("should reject non-bigint timestamps", () => {
      const invalidInput = {
        ...mockEmailInput,
        from_claimable: "123456" as any,
      }
      expect(() => service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput)).toThrow(
        "from_claimable must be a bigint",
      )

      const invalidInput2 = {
        ...mockEmailInput,
        until_claimable: 123456 as any,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput2),
      ).toThrow("until_claimable must be a bigint")
    })

    it("should reject negative timestamps", () => {
      const invalidInput = {
        ...mockEmailInput,
        from_claimable: -1n,
      }
      expect(() => service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput)).toThrow(
        "from_claimable must be non-negative",
      )

      const invalidInput2 = {
        ...mockEmailInput,
        until_claimable: -1n,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput2),
      ).toThrow("until_claimable must be non-negative")
    })

    it("should reject invalid timestamp range", () => {
      const invalidInput = {
        ...mockEmailInput,
        from_claimable: 1000n,
        until_claimable: 500n,
      }
      expect(() => service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput)).toThrow(
        "until_claimable must be greater than from_claimable",
      )
    })

    it("should reject missing registry_address for email paylinks", () => {
      const invalidInput = {
        ...mockEmailInput,
        registry_address: undefined as any,
      }
      expect(() => service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput)).toThrow(
        "registry_address is required for email paylinks",
      )

      const invalidInput2 = {
        ...mockEmailInput,
        registry_address: null as any,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.sendToEmail, invalidInput2),
      ).toThrow("registry_address is required for email paylinks")
    })

    it("should reject missing registry_address for name paylinks", async () => {
      const nameInput = {
        amount: 1000000n,
        hash: Fr.random(),
        token: await AztecAddress.random(),
        from_claimable: 0n,
        until_claimable: 1000n,
        registry_address: undefined as any,
      }
      expect(() => service.getConstructorArgs(DEFAULT_CONTRACTS.zkpEscrow, nameInput)).toThrow(
        "registry_address is required for name paylinks",
      )
    })

    it("should allow twitter paylinks without registry_address", async () => {
      const twitterInput = {
        amount: 1000000n,
        hash: Fr.random(),
        token: await AztecAddress.random(),
        from_claimable: 0n,
        until_claimable: 1000n,
      }
      // Should not throw
      const args = service.getConstructorArgs(DEFAULT_CONTRACTS.twitterTLS, twitterInput)
      expect(args).toHaveLength(5)
      expect(args).toEqual([
        twitterInput.amount,
        twitterInput.hash,
        twitterInput.token,
        twitterInput.from_claimable,
        twitterInput.until_claimable,
      ])
    })
  })
})

describe("PaylinkService class ID assertion", () => {
  it("getContractInstance succeeds with correct hardcoded class ID", async () => {
    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkTwitter)

    const mockContractService = {
      getArtifactForContract: vi.fn().mockResolvedValue(artifact),
    }
    const service = new PaylinkService(
      {} as any,
      {} as any,
      {} as any,
      mockContractService as any,
      undefined,
      undefined,
    )

    const result = await service.getContractInstance(
      DEFAULT_CONTRACTS.paylinkTwitter,
      [Fr.ZERO, Fr.ZERO, Fr.ZERO, Fr.ZERO, Fr.ZERO, Fr.ZERO],
    )
    expect(result.instance).toBeDefined()
    expect(result.secret).toBeDefined()
    expect(result.artifact).toBe(artifact)
  })

  it("getContractInstance throws when artifact produces wrong class ID", async () => {
    // Feed the paylinkEmail artifact when escrowtype is paylinkTwitter — class ID won't match
    const wrongArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkEmail)

    const mockContractService = {
      getArtifactForContract: vi.fn().mockResolvedValue(wrongArtifact),
    }
    const service = new PaylinkService(
      {} as any,
      {} as any,
      {} as any,
      mockContractService as any,
      undefined,
      undefined,
    )

    await expect(
      service.getContractInstance(
        DEFAULT_CONTRACTS.paylinkTwitter,
        [Fr.ZERO, Fr.ZERO, Fr.ZERO, Fr.ZERO, Fr.ZERO, Fr.ZERO],
      ),
    ).rejects.toThrow("Unexpected class ID for paylinkTwitter")
  })
})
