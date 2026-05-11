/**
 * BTT — createRegisterTagRouter POST /
 *
 * Branch Tree Test covering every path through the register-tag route handler:
 *   - Missing / malformed fields (Zod body validation)
 *   - Tag normalization + validation
 *   - Schnorr signature verification (test mode skips)
 *   - App Attest assertion (when enabled + attested)
 *   - Stealth key validation (when provided)
 *   - Registration conflicts (tag taken, account has tag)
 *   - Unexpected errors
 *
 * Schnorr signature verification and stealth key validation are mocked
 * via vi.mock to control outcomes without real cryptographic operations.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest"
import type { Server } from "node:http"
import express from "express"

import { createRegisterTagRouter } from "../../../src/routes/registerTag.js"
import type { IUserStore } from "../../../src/stores/IUserStore.js"
import { XmtpAddressConflictError } from "../../../src/stores/IUserStore.js"
import type { AppAttestVerifier } from "../../../src/services/AppAttestVerifier.js"
import type { PgAppAttestStore } from "../../../src/stores/PgAppAttestStore.js"
import type { GatewayConfig } from "../../../src/utils/config.js"

// ── Mock schnorrAuth ────────────────────────────────────────────────────────

const mockVerifyTagSignature = vi.fn<[Buffer, any, any], Promise<boolean>>()

vi.mock("../../../src/utils/schnorrAuth.js", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    verifyTagSignature: (...args: [Buffer, any, any]) => mockVerifyTagSignature(...args),
  }
})

// ── Mock StealthAddressService ──────────────────────────────────────────────

const mockValidateStealthKeys = vi.fn()

vi.mock("../../../src/services/StealthAddressService.js", () => ({
  StealthAddressService: {
    validateStealthKeys: (...args: unknown[]) => mockValidateStealthKeys(...args),
  },
}))

// ── Test constants ──────────────────────────────────────────────────────────

const TEST_TAG = "alice"
const TEST_L2 = "0x" + "aa".repeat(32)
const TEST_TPK = "0x" + "bb".repeat(32)
const TEST_ROLLUP = "test-rollup"
const TEST_SIG = "0x" + "cc".repeat(64) // 64 bytes hex
const TEST_XMTP = "0x" + "ef".repeat(20) // EIP-55 20-byte hex

const DUMMY_HEX = "0x0000000000000000000000000000000000000000" as `0x${string}`
const DUMMY_KEY =
  "0x0000000000000000000000000000000000000000000000000000000000000001" as `0x${string}`

const BASE_CONFIG: Omit<GatewayConfig, "IS_TEST_MODE"> = {
  signerPrivateKey: DUMMY_KEY,
  l1RpcUrl: "",
  l1ChainId: 0n,
  rollupId: TEST_ROLLUP,
  factoryAddress: DUMMY_HEX,
  portalAddress: DUMMY_HEX,
  tokenAddress: DUMMY_HEX,
  relayerUrl: "",
  port: 0,
  responseTtl: 0,
  sweepPollInterval: 999_999_999,
  sweepStaleAfterMs: 999_999_999,
  sweepReconcileInterval: 999_999_999,
  resolverAddress: DUMMY_HEX,
  APP_ATTEST_ENABLED: false,
  TAG_RESOLVER_ONLY: true,
}

const VALID_BODY = {
  tag: TEST_TAG,
  l2Address: TEST_L2,
  taggingPublicKey: TEST_TPK,
  rollupId: TEST_ROLLUP,
  signature: TEST_SIG,
  xmtpAddress: TEST_XMTP,
}

// ── Mocks ───────────────────────────────────────────────────────────────────

const mockRegister = vi.fn()
const userStore = { register: mockRegister } as unknown as IUserStore

const mockVerifyAssertion = vi.fn<[string, string, string], Promise<boolean>>()
const appAttestVerifier = {
  verifyAssertion: mockVerifyAssertion,
} as unknown as AppAttestVerifier

const mockHasTaggingKey = vi.fn<[string], Promise<boolean>>()
const appAttestStore = { hasTaggingKey: mockHasTaggingKey } as unknown as PgAppAttestStore

// ── Servers ─────────────────────────────────────────────────────────────────

let testBaseUrl: string
let prodBaseUrl: string
let attestBaseUrl: string
let testServer: Server
let prodServer: Server
let attestServer: Server

function buildServer(
  overrides: Partial<GatewayConfig>,
): Promise<{ server: Server; baseUrl: string }> {
  const config = { ...BASE_CONFIG, IS_TEST_MODE: false, ...overrides } as GatewayConfig
  const app = express()
  app.use(express.json())
  app.use("/", createRegisterTagRouter(userStore, appAttestVerifier, appAttestStore, config))
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const addr = server.address() as { port: number }
      resolve({ server, baseUrl: `http://localhost:${addr.port}` })
    })
  })
}

beforeAll(async () => {
  const [test, prod, attest] = await Promise.all([
    buildServer({ IS_TEST_MODE: true }),
    buildServer({ IS_TEST_MODE: false }),
    buildServer({ IS_TEST_MODE: true, APP_ATTEST_ENABLED: true }),
  ])
  testServer = test.server
  testBaseUrl = test.baseUrl
  prodServer = prod.server
  prodBaseUrl = prod.baseUrl
  attestServer = attest.server
  attestBaseUrl = attest.baseUrl
})

afterAll(() => {
  testServer?.close()
  prodServer?.close()
  attestServer?.close()
})

beforeEach(() => {
  vi.clearAllMocks()
})

// ── Helpers ─────────────────────────────────────────────────────────────────

function post(baseUrl: string, body?: Record<string, unknown>) {
  return fetch(baseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  })
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe("createRegisterTagRouter POST /", () => {
  // ── Missing fields ────────────────────────────────────────────────────

  describe("given required fields are missing", () => {
    describe("when body is empty", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await post(testBaseUrl, {})
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })

    describe("when tag is missing", () => {
      it("should respond 400 with validation failed error", async () => {
        const { tag: _, ...rest } = VALID_BODY
        const res = await post(testBaseUrl, rest)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.field === "tag")).toBe(true)
      })
    })

    describe("when l2Address is missing", () => {
      it("should respond 400 with validation failed error", async () => {
        const { l2Address: _, ...rest } = VALID_BODY
        const res = await post(testBaseUrl, rest)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.field === "l2Address")).toBe(true)
      })
    })

    describe("when taggingPublicKey is missing", () => {
      it("should respond 400 with validation failed error", async () => {
        const { taggingPublicKey: _, ...rest } = VALID_BODY
        const res = await post(testBaseUrl, rest)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.field === "taggingPublicKey")).toBe(true)
      })
    })

    describe("when rollupId is missing", () => {
      it("should respond 400 with validation failed error", async () => {
        const { rollupId: _, ...rest } = VALID_BODY
        const res = await post(testBaseUrl, rest)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.field === "rollupId")).toBe(true)
      })
    })

    describe("when signature is missing", () => {
      it("should respond 400 with validation failed error", async () => {
        const { signature: _, ...rest } = VALID_BODY
        const res = await post(testBaseUrl, rest)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.field === "signature")).toBe(true)
      })
    })

    describe("when xmtpAddress is missing", () => {
      // Required by the XMTP identity consolidation (Unit 2). Covers the
      // scenario the retired xmtp-registry service previously guarded with
      // its own schema-level validation.
      it("should respond 400 with validation failed error", async () => {
        const { xmtpAddress: _, ...rest } = VALID_BODY
        const res = await post(testBaseUrl, rest)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.field === "xmtpAddress")).toBe(true)
      })
    })
  })

  // ── Malformed fields ──────────────────────────────────────────────────

  describe("given fields are malformed", () => {
    describe("when l2Address has wrong format", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await post(testBaseUrl, { ...VALID_BODY, l2Address: "not-an-address" })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.message.includes("Invalid l2Address"))).toBe(true)
      })
    })

    describe("when taggingPublicKey has wrong format", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await post(testBaseUrl, { ...VALID_BODY, taggingPublicKey: "not-hex" })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(
          body.details.some((d: any) => d.message.includes("Invalid taggingPublicKey")),
        ).toBe(true)
      })
    })

    describe("when tag fails validation after normalization", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await post(testBaseUrl, { ...VALID_BODY, tag: "-!" })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.field === "tag")).toBe(true)
      })
    })

    describe("when xmtpAddress has wrong format", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await post(testBaseUrl, { ...VALID_BODY, xmtpAddress: "not-an-address" })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(
          body.details.some((d: any) => d.message.includes("Invalid xmtpAddress")),
        ).toBe(true)
      })
    })

    describe("when xmtpInboxId is provided as empty string", () => {
      // Old xmtp-registry accepted omitted xmtpInboxId but rejected empty strings.
      // ens-gateway uses `z.string().min(1).optional()` so the same invariant holds.
      it("should respond 400 with validation failed error", async () => {
        const res = await post(testBaseUrl, { ...VALID_BODY, xmtpInboxId: "" })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })
  })

  // ── Test mode (signature skipped) ─────────────────────────────────────

  describe("given fields are valid and config.IS_TEST_MODE is true", () => {
    describe("when registration succeeds", () => {
      beforeEach(() => {
        mockRegister.mockResolvedValue(undefined)
      })

      it("should respond 201 with tag and l2Address and rollupId", async () => {
        const res = await post(testBaseUrl, VALID_BODY)
        expect(res.status).toBe(201)
        const body = await res.json()
        expect(body.tag).toBe(TEST_TAG)
        expect(body.l2Address).toBe(TEST_L2)
        expect(body.rollupId).toBe(TEST_ROLLUP)
      })

      it("should normalize the tag before registering", async () => {
        await post(testBaseUrl, { ...VALID_BODY, tag: "@Alice.zk.money" })
        expect(mockRegister).toHaveBeenCalledWith(
          "alice",
          expect.any(String),
          expect.any(String),
          expect.any(String),
          expect.any(Object),
        )
      })

      it("should accept requests that omit xmtpInboxId", async () => {
        // xmtp-registry allowed optional xmtpInboxId; ens-gateway preserves that.
        // xmtpAddress remains required, xmtpInboxId is optional on registration.
        const { xmtpInboxId: _, ...rest } = VALID_BODY as Record<string, unknown>
        const res = await post(testBaseUrl, rest)
        expect(res.status).toBe(201)
      })

      it("should forward xmtpAddress + xmtpInboxId into the store call", async () => {
        await post(testBaseUrl, { ...VALID_BODY, xmtpInboxId: "abcd1234abcd1234" })
        expect(mockRegister).toHaveBeenCalledWith(
          expect.any(String),
          expect.any(String),
          expect.any(String),
          expect.any(String),
          expect.objectContaining({
            xmtpAddress: TEST_XMTP,
            xmtpInboxId: "abcd1234abcd1234",
          }),
        )
      })
    })

    describe("when tag is already taken", () => {
      beforeEach(() => {
        mockRegister.mockRejectedValue(new Error("tag already taken"))
      })

      it("should respond 409 with tag already taken", async () => {
        const res = await post(testBaseUrl, VALID_BODY)
        expect(res.status).toBe(409)
        const body = await res.json()
        expect(body.error).toBe("tag already taken")
      })
    })

    describe("when xmtpAddress is already bound to a different account", () => {
      beforeEach(() => {
        mockRegister.mockRejectedValue(new XmtpAddressConflictError())
      })

      it("should respond 409 with XMTP_ADDRESS_OWNED_ELSEWHERE code", async () => {
        const res = await post(testBaseUrl, VALID_BODY)
        expect(res.status).toBe(409)
        const body = await res.json()
        expect(body.code).toBe("XMTP_ADDRESS_OWNED_ELSEWHERE")
        expect(body.error).toMatch(/xmtp address/i)
      })
    })

    describe("when userStore.register throws unexpected error", () => {
      beforeEach(() => {
        mockRegister.mockRejectedValue(new Error("db connection lost"))
      })

      it("should respond 500 with the error message", async () => {
        const res = await post(testBaseUrl, VALID_BODY)
        expect(res.status).toBe(500)
        const body = await res.json()
        expect(body.error).toBe("db connection lost")
      })
    })
  })

  // ── Production mode (signature verified) ──────────────────────────────

  describe("given fields are valid and config.IS_TEST_MODE is false", () => {
    describe("when signature format is invalid", () => {
      it("should respond 400 with invalid signature format", async () => {
        const res = await post(prodBaseUrl, { ...VALID_BODY, signature: "not-a-signature" })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toContain("Invalid signature format")
      })
    })

    describe("when taggingPublicKey cannot be parsed as Point", () => {
      it("should respond 400 with invalid taggingPublicKey", async () => {
        // Valid hex but not a valid Grumpkin point
        const res = await post(prodBaseUrl, {
          ...VALID_BODY,
          signature: "0x" + "00".repeat(64),
          taggingPublicKey: "0x" + "ff".repeat(32),
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toContain("Invalid taggingPublicKey")
      })
    })

    describe("when signature verification fails", () => {
      beforeEach(() => {
        mockVerifyTagSignature.mockResolvedValue(false)
      })

      it("should respond 401 with invalid signature", async () => {
        const res = await post(prodBaseUrl, {
          ...VALID_BODY,
          // Valid format but wrong signature — SchnorrSignature.fromString needs 0x + 128 hex chars
          signature: "0x" + "00".repeat(64),
          // Valid Grumpkin point (use the zero point representation)
          taggingPublicKey:
            "0x0000000000000000000000000000000000000000000000000000000000000000" +
            "0000000000000000000000000000000000000000000000000000000000000001",
        })
        expect(res.status).toBe(401)
        const body = await res.json()
        expect(body.error).toBe("Invalid signature")
      })
    })

    describe("when signature verification succeeds", () => {
      beforeEach(() => {
        mockVerifyTagSignature.mockResolvedValue(true)
        mockRegister.mockResolvedValue(undefined)
      })

      it("should respond 201 with tag and l2Address and rollupId", async () => {
        const res = await post(prodBaseUrl, {
          ...VALID_BODY,
          signature: "0x" + "00".repeat(64),
          taggingPublicKey:
            "0x0000000000000000000000000000000000000000000000000000000000000000" +
            "0000000000000000000000000000000000000000000000000000000000000001",
        })
        expect(res.status).toBe(201)
        const body = await res.json()
        expect(body.tag).toBe(TEST_TAG)
      })
    })
  })

  // ── App Attest ────────────────────────────────────────────────────────

  describe("given App Attest is enabled and account is attested", () => {
    beforeEach(() => {
      mockHasTaggingKey.mockResolvedValue(true)
      mockRegister.mockResolvedValue(undefined)
    })

    describe("when assertion is missing", () => {
      it("should respond 400 with assertion required", async () => {
        const res = await post(attestBaseUrl, VALID_BODY)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toContain("assertion required")
      })
    })

    describe("when assertion verification fails", () => {
      beforeEach(() => {
        mockVerifyAssertion.mockResolvedValue(false)
      })

      it("should respond 401 with invalid assertion", async () => {
        const res = await post(attestBaseUrl, {
          ...VALID_BODY,
          attestAssertion: "dGVzdA==",
          keyId: "test-key-id",
        })
        expect(res.status).toBe(401)
        const body = await res.json()
        expect(body.error).toContain("Invalid App Attest assertion")
      })
    })

    describe("when assertion verification succeeds", () => {
      beforeEach(() => {
        mockVerifyAssertion.mockResolvedValue(true)
      })

      it("should proceed to registration", async () => {
        const res = await post(attestBaseUrl, {
          ...VALID_BODY,
          attestAssertion: "dGVzdA==",
          keyId: "test-key-id",
        })
        expect(res.status).toBe(201)
        expect(mockRegister).toHaveBeenCalled()
      })
    })
  })

  // ── Stealth keys ──────────────────────────────────────────────────────

  describe("given stealth keys are provided", () => {
    const STEALTH_BODY = {
      ...VALID_BODY,
      spendingPublicKey: "0x" + "dd".repeat(33),
      viewingKeyNodeXpriv: "xprv-test",
      refundBasePublicKey: "0x" + "ee".repeat(33),
      stealthSignature: "0x" + "ff".repeat(64),
    }

    describe("when stealth validation fails", () => {
      beforeEach(() => {
        mockValidateStealthKeys.mockReturnValue({
          ok: false,
          status: 400,
          error: "stealthSignature required when providing stealth keys",
        })
        mockRegister.mockResolvedValue(undefined)
      })

      it("should respond with the stealth validation error", async () => {
        const res = await post(testBaseUrl, STEALTH_BODY)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toContain("stealthSignature required")
      })
    })

    describe("when stealth validation succeeds", () => {
      beforeEach(() => {
        mockValidateStealthKeys.mockReturnValue({ ok: true })
        mockRegister.mockResolvedValue(undefined)
      })

      it("should register with stealth keys", async () => {
        const res = await post(testBaseUrl, STEALTH_BODY)
        expect(res.status).toBe(201)
        expect(mockRegister).toHaveBeenCalledWith(
          TEST_TAG,
          TEST_TPK,
          TEST_L2,
          TEST_ROLLUP,
          expect.objectContaining({
            spendingPublicKey: STEALTH_BODY.spendingPublicKey,
            viewingKeyNodeXpriv: STEALTH_BODY.viewingKeyNodeXpriv,
            refundBasePublicKey: STEALTH_BODY.refundBasePublicKey,
          }),
        )
      })
    })
  })

  // ── Unexpected error ──────────────────────────────────────────────────

  describe("given an unexpected error is thrown", () => {
    beforeEach(() => {
      mockRegister.mockRejectedValue(new Error("catastrophic failure"))
    })

    it("should respond 500 with the error message", async () => {
      const res = await post(testBaseUrl, VALID_BODY)
      expect(res.status).toBe(500)
      const body = await res.json()
      expect(body.error).toBe("catastrophic failure")
    })
  })
})
