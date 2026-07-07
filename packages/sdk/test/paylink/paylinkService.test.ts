import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { PaylinkInitParams, PaylinkService } from "../../src/services/PaylinkService.js"
import { derivePaylinkKeys } from "../../src/services/paylink/paylinkKeys.js"
import { Fr } from "@aztec/aztec.js/fields"
import { Buffer } from "buffer"
import { EMAIL_LEN, poseidon2HashPackedString } from "../../src/email/utils.js"
import { DEFAULT_CONTRACTS, hashAndTruncate, ZKPassportHelper } from "../../src/index.js"
import { ZKJWT_VKEY_HASH } from "../../../core/src/constants/index.js"
import { getDiscloseParameterCommitment } from "@zkpassport/utils"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { AztecAddress } from "@aztec/aztec.js/addresses"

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

  describe("serverless link (generate + parse)", () => {
    it("generates an inline link and parses it back to the original params", async () => {
      const params = {
        secret: Fr.random(),
        initHash: Fr.random(),
        txHash: Fr.random().toString(),
        paylinkType: DEFAULT_CONTRACTS.paylinkEmail,
        amount: 1_000_000n,
        commitment: Fr.random(),
        taggingPublicKey: (await derivePaylinkKeys()).publicKeys.masterTaggingPublicKey,
      }

      const service = new PaylinkService(null as any, null as any, null as any, null as any)
      const url = await service.generatePaymentLink(params)

      expect(url).toContain("paylink.zk.money/claim#")
      expect(url.split("#")).toHaveLength(2)

      const parsed = await PaylinkService.parsePaylinkUrl(url)
      expect(parsed.secret.toString()).toBe(params.secret.toString())
      expect(parsed.initHash.toString()).toBe(params.initHash.toString())
      expect(Fr.fromString(parsed.txHash).toString()).toBe(Fr.fromString(params.txHash).toString())
      expect(parsed.paylinkType).toBe(params.paylinkType)
      expect(parsed.amount).toBe(params.amount)
      expect(parsed.commitment?.toString()).toBe(params.commitment.toString())
      expect(parsed.taggingPublicKey?.equals(params.taggingPublicKey)).toBe(true)
    })

    it("throws on a URL with no fragment", async () => {
      await expect(PaylinkService.parsePaylinkUrl("https://paylink.zk.money/claim")).rejects.toThrow(
        "Invalid paylink URL format",
      )
    })
  })

  describe("Compute Commitment Hash", () => {
    let service: PaylinkService

    beforeEach(() => {
      service = new PaylinkService(null as any, null as any, null as any, null as any, null as any)
    })

    it("should compute the commitment hash for an email paylink", async () => {
      const input = { email: "test@example.com" }
      const commitmentHash = await service.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkEmail,
        input,
      )
      expect(commitmentHash).toBeDefined()

      // reconstruct the commitment by hand
      const emailHash = poseidon2HashPackedString(input.email, EMAIL_LEN)
      expect(emailHash).toBe(commitmentHash)
    })

    it("should reject non-string email input", async () => {
      const input1 = { email: 123 }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, input1 as any),
      ).rejects.toThrow("Email must be a string")

      const input2 = { email: [1, 2, 3] }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, input2 as any),
      ).rejects.toThrow("Email must be a string")

      const input3 = { email: { name: "John" } }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, input3 as any),
      ).rejects.toThrow("Email must be a string")

      const input4 = { email: null }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, input4 as any),
      ).rejects.toThrow("Email must be a string")

      const input5 = { email: undefined }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, input5 as any),
      ).rejects.toThrow("Email must be a string")
    })

    it("should reject empty email input", async () => {
      const input1 = { email: "" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, input1),
      ).rejects.toThrow("Email must not be empty")

      const input2 = { email: "   " }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, input2),
      ).rejects.toThrow("Email must not be empty")
    })

    it("should reject invalid email format", async () => {
      const input1 = { email: "notanemail" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, input1),
      ).rejects.toThrow("Email must be valid")

      const input2 = { email: "@example.com" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, input2),
      ).rejects.toThrow("Email must have characters before @")

      const input3 = { email: "test@" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, input3),
      ).rejects.toThrow("Email must have characters after @")
    })

    it("should reject email that exceeds byte length", async () => {
      // Create an email that's longer than 64 bytes
      const longEmail = "a".repeat(60) + "@example.com" // This will exceed 64 bytes
      const input = { email: longEmail }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, input),
      ).rejects.toThrow("exceeds 64 byte limit")
    })

    it("deals with name commitment", async () => {
      const input = { firstName: "John", lastName: "Smith" }
      const commitment = await service.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkZKPName,
        input,
      )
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
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input1 as any),
      ).rejects.toThrow("firstName must be a string")

      const input2 = { firstName: null, lastName: "Smith" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input2 as any),
      ).rejects.toThrow("firstName must be a string")

      const input3 = { firstName: undefined, lastName: "Smith" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input3 as any),
      ).rejects.toThrow("firstName must be a string")

      const input4 = { firstName: ["John"], lastName: "Smith" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input4 as any),
      ).rejects.toThrow("firstName must be a string")
    })

    it("should reject non-string lastName input", async () => {
      const input1 = { firstName: "John", lastName: 456 }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input1 as any),
      ).rejects.toThrow("lastName must be a string")

      const input2 = { firstName: "John", lastName: null }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input2 as any),
      ).rejects.toThrow("lastName must be a string")

      const input3 = { firstName: "John", lastName: {} }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input3 as any),
      ).rejects.toThrow("lastName must be a string")
    })

    it("should reject empty name inputs", async () => {
      const input1 = { firstName: "", lastName: "Smith" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input1),
      ).rejects.toThrow("firstName must not be empty")

      const input2 = { firstName: "   ", lastName: "Smith" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input2),
      ).rejects.toThrow("firstName must not be empty")

      const input3 = { firstName: "John", lastName: "" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input3),
      ).rejects.toThrow("lastName must not be empty")

      const input4 = { firstName: "John", lastName: "   " }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input4),
      ).rejects.toThrow("lastName must not be empty")
    })

    it("should reject invalid name input types", async () => {
      const input1 = "John Smith"
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input1 as any),
      ).rejects.toThrow("Name input must be an object")

      const input2 = 123
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input2 as any),
      ).rejects.toThrow("Name input must be an object")

      const input3 = ["John", "Smith"]
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input3 as any),
      ).rejects.toThrow("Name input must be an object")

      const input4 = null
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkZKPName, input4 as any),
      ).rejects.toThrow("Name input must be an object")
    })

    // same for this, need to think of some failure cases here
    it("deals with twitter commitment", async () => {
      const input = { username: "niallinio" }
      const commitment = await service.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkTwitter,
        input,
      )
      expect(commitment).toBeDefined()

      // Processor normalizes to quoted format to match Twitter API JSON response
      const quotedUsername = `"${input.username}"`
      const usernameBytes = Buffer.from(quotedUsername, "utf8")
      const usernameHash = sha256(usernameBytes)
      const usernameFr = Fr.fromBufferReduce(Buffer.from(usernameHash))
      expect(usernameFr.toString()).toBe(commitment.toString())
    })

    it("deals with twitter commitment with quotes", async () => {
      // Quotes are stripped before hashing — all these should produce sha256("niallinio")
      const input = { username: '"niallinio"' }
      const commitment = await service.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkTwitter,
        input,
      )
      expect(commitment).toBeDefined()

      // The processor strips then re-adds double quotes to match Twitter API format
      const usernameBytes = Buffer.from('"niallinio"', "utf8")
      const usernameHash = sha256(usernameBytes)
      const usernameFr = Fr.fromBufferReduce(Buffer.from(usernameHash))
      expect(usernameFr.toString()).toBe(commitment.toString())

      // deals with input as a string (no quotes)
      const input2 = "niallinio"
      const commitment2 = await service.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkTwitter,
        input2,
      )
      expect(commitment2.toString()).toBe(commitment.toString())

      // trailing quote is stripped
      const input3 = { username: "niallinio'" }
      const commitment3 = await service.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkTwitter,
        input3,
      )
      expect(commitment3.toString()).toBe(commitment.toString())
    })

    it("inserts non string input", async () => {
      const input = { username: 123 }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkTwitter, input as any),
      ).rejects.toThrow("Username must be a string")

      const input2 = { username: [1, 2, 3] }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkTwitter, input2 as any),
      ).rejects.toThrow("Username must be a string")

      const input3 = { username: { name: "John" } }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkTwitter, input3 as any),
      ).rejects.toThrow("Username must be a string")

      const input4 = { username: 19281938n }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkTwitter, input4 as any),
      ).rejects.toThrow("Username must be a string")
    })

    it("inserts empty string input", async () => {
      const input = { username: "" }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkTwitter, input as any),
      ).rejects.toThrow("Username must not be empty")

      const input2 = { username: null }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkTwitter, input2 as any),
      ).rejects.toThrow("Username must be a string")

      const input3 = { username: undefined }
      await expect(
        service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkTwitter, input3 as any),
      ).rejects.toThrow("Username must be a string")
    })

    // TODO: some cases for the twitter name hash and some failure cases
  })

  describe("Getting contract name for type", () => {
    let service: PaylinkService

    beforeEach(() => {
      service = new PaylinkService(null as any, null as any, null as any, null as any, null as any)
    })

    it("should get correct name for paylink types", async () => {
      const name = service.getContractNameForType(DEFAULT_CONTRACTS.paylinkEmail)
      expect(name).toBe(DEFAULT_CONTRACTS.paylinkEmail)

      const name2 = service.getContractNameForType(DEFAULT_CONTRACTS.paylinkZKPName)
      expect(name2).toBe(DEFAULT_CONTRACTS.paylinkZKPName)

      const name3 = service.getContractNameForType(DEFAULT_CONTRACTS.paylinkTwitter)
      expect(name3).toBe(DEFAULT_CONTRACTS.paylinkTwitter)
    })

    it("should throw error for unsupported paylink type", () => {
      expect(() => service.getContractNameForType("unsupported" as any)).toThrow(
        "Unsupported paylink type: unsupported",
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
      vkey_hash: Fr.fromHexString(ZKJWT_VKEY_HASH),
    }

    beforeEach(() => {
      service = new PaylinkService(null as any, null as any, null as any, null as any, null as any)
    })

    it("should get correct constructor arguments for email paylink", async () => {
      const args = service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkEmail, mockEmailInput)
      expect(args).toEqual([
        mockEmailInput.amount,
        mockEmailInput.registry_address,
        mockEmailInput.vkey_hash,
        mockEmailInput.hash,
        mockEmailInput.from_claimable,
        mockEmailInput.until_claimable,
        mockEmailInput.token,
      ])
    })

    it("should reject non-bigint amount", () => {
      const invalidInput = {
        ...mockEmailInput,
        amount: "1000000" as any,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkEmail, invalidInput),
      ).toThrow("amount must be a bigint")

      const invalidInput2 = {
        ...mockEmailInput,
        amount: 1000000 as any,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkEmail, invalidInput2),
      ).toThrow("amount must be a bigint")
    })

    it("should reject zero or negative amount", () => {
      const invalidInput = {
        ...mockEmailInput,
        amount: 0n,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkEmail, invalidInput),
      ).toThrow("amount must be greater than 0")

      const invalidInput2 = {
        ...mockEmailInput,
        amount: -100n,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkEmail, invalidInput2),
      ).toThrow("amount must be greater than 0")
    })

    it("should reject missing hash", () => {
      const invalidInput = {
        ...mockEmailInput,
        hash: null as any,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkEmail, invalidInput),
      ).toThrow("hash must be provided")

      const invalidInput2 = {
        ...mockEmailInput,
        hash: undefined as any,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkEmail, invalidInput2),
      ).toThrow("hash must be provided")
    })

    it("should reject missing token", () => {
      const invalidInput = {
        ...mockEmailInput,
        token: null as any,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkEmail, invalidInput),
      ).toThrow("token must be provided")
    })

    it("should reject non-bigint timestamps", () => {
      const invalidInput = {
        ...mockEmailInput,
        from_claimable: "123456" as any,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkEmail, invalidInput),
      ).toThrow("from_claimable must be a bigint")

      const invalidInput2 = {
        ...mockEmailInput,
        until_claimable: 123456 as any,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkEmail, invalidInput2),
      ).toThrow("until_claimable must be a bigint")
    })

    it("should reject negative timestamps", () => {
      const invalidInput = {
        ...mockEmailInput,
        from_claimable: -1n,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkEmail, invalidInput),
      ).toThrow("from_claimable must be non-negative")

      const invalidInput2 = {
        ...mockEmailInput,
        until_claimable: -1n,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkEmail, invalidInput2),
      ).toThrow("until_claimable must be non-negative")
    })

    it("should reject invalid timestamp range", () => {
      const invalidInput = {
        ...mockEmailInput,
        from_claimable: 1000n,
        until_claimable: 500n,
      }
      expect(() =>
        service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkEmail, invalidInput),
      ).toThrow("until_claimable must be greater than from_claimable")
    })

    it("should get correct constructor arguments for twitter paylink", async () => {
      const twitterInput = {
        amount: 1000000n,
        hash: Fr.random(),
        token: await AztecAddress.random(),
        from_claimable: 0n,
        until_claimable: 1000n,
      }
      const args = service.getConstructorArgs(DEFAULT_CONTRACTS.paylinkTwitter, twitterInput)
      expect(args).toHaveLength(5)
      expect(args).toEqual([
        twitterInput.amount,
        twitterInput.hash,
        twitterInput.from_claimable,
        twitterInput.until_claimable,
        twitterInput.token,
      ])
    })
  })
})
