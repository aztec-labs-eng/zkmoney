/**
 * BTT — createAttestKeyRouter POST /
 *
 * Branch Tree Test covering every path through the attest-key route handler:
 *   - Missing / empty fields
 *   - Malformed fields (l2Address format, keyId base64, attestation base64 + size)
 *   - User lookup (not found, throws)
 *   - Test mode path (register succeeds / throws)
 *   - Production path (verify null / throws / succeeds → register succeeds / throws)
 *
 * All dependencies are mocked — no DB or external services required.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest"
import { createHash } from "node:crypto"
import type { Server } from "node:http"
import express from "express"

import { createAttestKeyRouter } from "../../../src/routes/attestKey.js"
import type { IUserStore, OwnerRecord } from "../../../src/stores/IUserStore.js"
import type { AppAttestVerifier } from "../../../src/services/AppAttestVerifier.js"
import type { PgAppAttestStore } from "../../../src/stores/PgAppAttestStore.js"
import type { GatewayConfig } from "../../../src/utils/config.js"

// ── Test constants ──────────────────────────────────────────────────────────

const OWNER: OwnerRecord = {
  userId: "user-uuid-1",
  tag: "alice",
  taggingPublicKey: "0x" + "a1".repeat(32),
  rollupId: "test-rollup",
  editCount: 0,
  registeredAt: Date.now(),
}

const TEST_L2 = "0x" + "aa".repeat(32)
const TEST_KEY_ID = createHash("sha256").update("test-key").digest("base64")
const TEST_ATTESTATION = "dGVzdA==" // base64("test")
const VERIFIED_PUB_KEY = "04" + "ab".repeat(64)

const DUMMY_HEX = "0x0000000000000000000000000000000000000000" as `0x${string}`
const DUMMY_KEY =
  "0x0000000000000000000000000000000000000000000000000000000000000001" as `0x${string}`

const BASE_CONFIG: Omit<GatewayConfig, "IS_TEST_MODE"> = {
  signerPrivateKey: DUMMY_KEY,
  l1RpcUrl: "",
  l1ChainId: 0n,
  rollupId: "test-rollup",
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
  APP_ATTEST_ENABLED: true,
  TAG_RESOLVER_ONLY: true,
}

// ── Mocks ───────────────────────────────────────────────────────────────────

const mockGetByOwner = vi.fn<[string], Promise<OwnerRecord | undefined>>()
const userStore = { getByOwner: mockGetByOwner } as unknown as IUserStore

const mockVerifyAttestation = vi.fn<
  [string, string, string],
  Promise<{ publicKey: string } | null>
>()
const appAttestVerifier = {
  verifyAttestation: mockVerifyAttestation,
} as unknown as AppAttestVerifier

const mockRegister = vi.fn<[string, string, string], Promise<void>>()
const appAttestStore = { register: mockRegister } as unknown as PgAppAttestStore

// ── Servers (one per IS_TEST_MODE value) ────────────────────────────────────

let prodBaseUrl: string
let testBaseUrl: string
let prodServer: Server
let testServer: Server

function buildServer(testMode: boolean): Promise<{ server: Server; baseUrl: string }> {
  const config: GatewayConfig = { ...BASE_CONFIG, IS_TEST_MODE: testMode }
  const app = express()
  app.use(express.json())
  app.use("/", createAttestKeyRouter(userStore, appAttestVerifier, appAttestStore, config))

  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const addr = server.address() as { port: number }
      resolve({ server, baseUrl: `http://localhost:${addr.port}` })
    })
  })
}

beforeAll(async () => {
  const [prod, test] = await Promise.all([buildServer(false), buildServer(true)])
  prodServer = prod.server
  prodBaseUrl = prod.baseUrl
  testServer = test.server
  testBaseUrl = test.baseUrl
})

afterAll(() => {
  prodServer?.close()
  testServer?.close()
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

describe("createAttestKeyRouter POST /", () => {
  // ── Missing / empty fields ──────────────────────────────────────────────

  describe("given request body is missing or empty", () => {
    describe("when body is completely empty object", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await post(prodBaseUrl, {})
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details).toBeDefined()
      })
    })

    describe("when keyId is missing", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await post(prodBaseUrl, {
          attestation: TEST_ATTESTATION,
          l2Address: TEST_L2,
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.field === "keyId")).toBe(true)
      })
    })

    describe("when attestation is missing", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await post(prodBaseUrl, {
          keyId: TEST_KEY_ID,
          l2Address: TEST_L2,
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.field === "attestation")).toBe(true)
      })
    })

    describe("when l2Address is missing", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await post(prodBaseUrl, {
          keyId: TEST_KEY_ID,
          attestation: TEST_ATTESTATION,
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.field === "l2Address")).toBe(true)
      })
    })

    describe("when all three fields are empty strings", () => {
      it("should respond 400 with validation failed error", async () => {
        const res = await post(prodBaseUrl, {
          keyId: "",
          attestation: "",
          l2Address: "",
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
      })
    })
  })

  // ── Malformed fields ────────────────────────────────────────────────────

  describe("given fields are present but malformed", () => {
    describe("when l2Address has no 0x prefix", () => {
      it("should respond 400 with invalid l2Address detail", async () => {
        const res = await post(prodBaseUrl, {
          keyId: TEST_KEY_ID,
          attestation: TEST_ATTESTATION,
          l2Address: "aa".repeat(32),
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.message.includes("Invalid l2Address"))).toBe(true)
      })
    })

    describe("when l2Address is too short", () => {
      it("should respond 400 with invalid l2Address detail", async () => {
        const res = await post(prodBaseUrl, {
          keyId: TEST_KEY_ID,
          attestation: TEST_ATTESTATION,
          l2Address: "0x" + "aa".repeat(16),
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.message.includes("Invalid l2Address"))).toBe(true)
      })
    })

    describe("when l2Address is too long", () => {
      it("should respond 400 with invalid l2Address detail", async () => {
        const res = await post(prodBaseUrl, {
          keyId: TEST_KEY_ID,
          attestation: TEST_ATTESTATION,
          l2Address: "0x" + "aa".repeat(33),
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.message.includes("Invalid l2Address"))).toBe(true)
      })
    })

    describe("when l2Address contains non-hex characters", () => {
      it("should respond 400 with invalid l2Address detail", async () => {
        const res = await post(prodBaseUrl, {
          keyId: TEST_KEY_ID,
          attestation: TEST_ATTESTATION,
          l2Address: "0x" + "gg".repeat(32),
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.message.includes("Invalid l2Address"))).toBe(true)
      })
    })

    describe("when l2Address contains SQL injection attempt", () => {
      it("should respond 400 with invalid l2Address detail", async () => {
        const res = await post(prodBaseUrl, {
          keyId: TEST_KEY_ID,
          attestation: TEST_ATTESTATION,
          l2Address: "0x'; DROP TABLE users;--",
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.message.includes("Invalid l2Address"))).toBe(true)
      })
    })

    describe("when keyId contains invalid base64 characters", () => {
      it("should respond 400 with invalid keyId detail", async () => {
        const res = await post(prodBaseUrl, {
          keyId: "invalid-base64!!!@#$",
          attestation: TEST_ATTESTATION,
          l2Address: TEST_L2,
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.message.includes("Invalid keyId"))).toBe(true)
      })
    })

    describe("when keyId is excessively long", () => {
      it("should respond 400 with invalid keyId detail", async () => {
        const res = await post(prodBaseUrl, {
          keyId: "A".repeat(257),
          attestation: TEST_ATTESTATION,
          l2Address: TEST_L2,
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.message.includes("Invalid keyId"))).toBe(true)
      })
    })

    describe("when attestation contains invalid base64 characters", () => {
      it("should respond 400 with invalid attestation detail", async () => {
        const res = await post(prodBaseUrl, {
          keyId: TEST_KEY_ID,
          attestation: "not-valid-base64!!!",
          l2Address: TEST_L2,
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toBe("Validation failed")
        expect(body.details.some((d: any) => d.message.includes("Invalid attestation"))).toBe(true)
      })
    })

    describe("when attestation exceeds max size limit", () => {
      it("should respond 413 payload too large", async () => {
        const res = await post(prodBaseUrl, {
          keyId: TEST_KEY_ID,
          attestation: "A".repeat(1_048_577),
          l2Address: TEST_L2,
        })
        // Express's default json body parser (100KB limit) rejects before route runs
        expect(res.status).toBe(413)
      })
    })
  })

  // ── Valid fields ────────────────────────────────────────────────────────

  describe("given all fields are valid", () => {
    describe("when userStore.getByOwner returns undefined", () => {
      beforeEach(() => {
        mockGetByOwner.mockResolvedValue(undefined)
      })

      it("should respond 404 with user not found error", async () => {
        const res = await post(prodBaseUrl, {
          keyId: TEST_KEY_ID,
          attestation: TEST_ATTESTATION,
          l2Address: TEST_L2,
        })
        expect(res.status).toBe(404)
        const body = await res.json()
        expect(body.error).toContain("register first")
      })
    })

    describe("when userStore.getByOwner throws", () => {
      beforeEach(() => {
        mockGetByOwner.mockRejectedValue(new Error("db connection lost"))
      })

      it("should respond 500 with the error message", async () => {
        const res = await post(prodBaseUrl, {
          keyId: TEST_KEY_ID,
          attestation: TEST_ATTESTATION,
          l2Address: TEST_L2,
        })
        expect(res.status).toBe(500)
        const body = await res.json()
        expect(body.error).toBe("db connection lost")
      })
    })

    describe("when user is found", () => {
      beforeEach(() => {
        mockGetByOwner.mockResolvedValue(OWNER)
      })

      // ── Test mode ─────────────────────────────────────────────────────

      describe("given config.IS_TEST_MODE is true", () => {
        describe("when appAttestStore.register succeeds", () => {
          beforeEach(() => {
            mockRegister.mockResolvedValue(undefined)
          })

          it("should register with dummy public key", async () => {
            await post(testBaseUrl, {
              keyId: TEST_KEY_ID,
              attestation: TEST_ATTESTATION,
              l2Address: TEST_L2,
            })
            expect(mockRegister).toHaveBeenCalledWith(
              TEST_KEY_ID,
              "04" + "00".repeat(64),
              expect.any(String),
            )
          })

          it("should register with the correct userId from owner record", async () => {
            await post(testBaseUrl, {
              keyId: TEST_KEY_ID,
              attestation: TEST_ATTESTATION,
              l2Address: TEST_L2,
            })
            expect(mockRegister).toHaveBeenCalledWith(
              expect.any(String),
              expect.any(String),
              OWNER.userId,
            )
          })

          it("should not call appAttestVerifier.verifyAttestation", async () => {
            await post(testBaseUrl, {
              keyId: TEST_KEY_ID,
              attestation: TEST_ATTESTATION,
              l2Address: TEST_L2,
            })
            expect(mockVerifyAttestation).not.toHaveBeenCalled()
          })

          it("should respond 201 with keyId", async () => {
            const res = await post(testBaseUrl, {
              keyId: TEST_KEY_ID,
              attestation: TEST_ATTESTATION,
              l2Address: TEST_L2,
            })
            expect(res.status).toBe(201)
            const body = await res.json()
            expect(body.keyId).toBe(TEST_KEY_ID)
          })
        })

        describe("when appAttestStore.register throws", () => {
          beforeEach(() => {
            mockRegister.mockRejectedValue(new Error("unique violation"))
          })

          it("should respond 500 with the error message", async () => {
            const res = await post(testBaseUrl, {
              keyId: TEST_KEY_ID,
              attestation: TEST_ATTESTATION,
              l2Address: TEST_L2,
            })
            expect(res.status).toBe(500)
            const body = await res.json()
            expect(body.error).toBe("unique violation")
          })
        })
      })

      // ── Production mode ───────────────────────────────────────────────

      describe("given config.IS_TEST_MODE is false", () => {
        describe("when appAttestVerifier.verifyAttestation returns null", () => {
          beforeEach(() => {
            mockVerifyAttestation.mockResolvedValue(null)
          })

          it("should respond 401 with attestation failed error", async () => {
            const res = await post(prodBaseUrl, {
              keyId: TEST_KEY_ID,
              attestation: TEST_ATTESTATION,
              l2Address: TEST_L2,
            })
            expect(res.status).toBe(401)
            const body = await res.json()
            expect(body.error).toContain("Attestation verification failed")
          })
        })

        describe("when appAttestVerifier.verifyAttestation throws", () => {
          beforeEach(() => {
            mockVerifyAttestation.mockRejectedValue(new Error("cbor parse error"))
          })

          it("should respond 500 with the error message", async () => {
            const res = await post(prodBaseUrl, {
              keyId: TEST_KEY_ID,
              attestation: TEST_ATTESTATION,
              l2Address: TEST_L2,
            })
            expect(res.status).toBe(500)
            const body = await res.json()
            expect(body.error).toBe("cbor parse error")
          })
        })

        describe("when appAttestVerifier.verifyAttestation returns a result", () => {
          beforeEach(() => {
            mockVerifyAttestation.mockResolvedValue({ publicKey: VERIFIED_PUB_KEY })
          })

          describe("when appAttestStore.register succeeds", () => {
            beforeEach(() => {
              mockRegister.mockResolvedValue(undefined)
            })

            it("should call verifyAttestation with correct clientDataHash", async () => {
              await post(prodBaseUrl, {
                keyId: TEST_KEY_ID,
                attestation: TEST_ATTESTATION,
                l2Address: TEST_L2,
              })
              const expectedHash = createHash("sha256").update(TEST_L2, "utf-8").digest("hex")
              expect(mockVerifyAttestation).toHaveBeenCalledWith(
                TEST_ATTESTATION,
                expectedHash,
                TEST_KEY_ID,
              )
            })

            it("should register with the verified public key", async () => {
              await post(prodBaseUrl, {
                keyId: TEST_KEY_ID,
                attestation: TEST_ATTESTATION,
                l2Address: TEST_L2,
              })
              expect(mockRegister).toHaveBeenCalledWith(
                TEST_KEY_ID,
                VERIFIED_PUB_KEY,
                expect.any(String),
              )
            })

            it("should register with the correct userId", async () => {
              await post(prodBaseUrl, {
                keyId: TEST_KEY_ID,
                attestation: TEST_ATTESTATION,
                l2Address: TEST_L2,
              })
              expect(mockRegister).toHaveBeenCalledWith(
                expect.any(String),
                expect.any(String),
                OWNER.userId,
              )
            })

            it("should respond 201 with keyId", async () => {
              const res = await post(prodBaseUrl, {
                keyId: TEST_KEY_ID,
                attestation: TEST_ATTESTATION,
                l2Address: TEST_L2,
              })
              expect(res.status).toBe(201)
              const body = await res.json()
              expect(body.keyId).toBe(TEST_KEY_ID)
            })
          })

          describe("when appAttestStore.register throws", () => {
            beforeEach(() => {
              mockRegister.mockRejectedValue(new Error("fk constraint"))
            })

            it("should respond 500 with the error message", async () => {
              const res = await post(prodBaseUrl, {
                keyId: TEST_KEY_ID,
                attestation: TEST_ATTESTATION,
                l2Address: TEST_L2,
              })
              expect(res.status).toBe(500)
              const body = await res.json()
              expect(body.error).toBe("fk constraint")
            })
          })
        })
      })
    })
  })
})
