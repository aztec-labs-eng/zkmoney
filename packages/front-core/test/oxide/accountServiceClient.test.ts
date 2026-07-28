import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"

import {
  AccountServiceClient,
  AccountServiceError,
  ATTEST_KEY_PREIMAGE,
  BUNDLER_DEPLOY_PREIMAGE,
  BUNDLER_BUNDLE_PREIMAGE,
  DOMAIN_SIGN_PREIMAGE,
  PAYMASTER_SPONSOR_PREIMAGE,
  deployCanonicalHash,
  sponsorRequestFingerprint,
  type DeployArgs,
  type UserOpJson,
} from "../../src/oxide/accountServiceClient"

// Stands in for the platform attestation (App Attest on mobile); returns a fixed
// assertion so the gated-route header can be asserted.
const assertionProvider = { generateAssertion: vi.fn(async () => "test-assertion") }

// ── Fixed parity vectors (shared byte-for-byte with the backend parity test) ──
const FIXED_OP: UserOpJson = {
  sender: "0x1111111111111111111111111111111111111111",
  nonce: "7",
  initCode: "0x",
  callData: "0xdeadbeef",
  accountGasLimits: `0x${"01".repeat(32)}`,
  preVerificationGas: "21000",
  gasFees: `0x${"02".repeat(32)}`,
  paymasterAndData: "0x",
  signature: "0x",
}

const FIXED_DEPLOY: DeployArgs = {
  bootstrap: "0x1111111111111111111111111111111111111111",
}

// Pinned in BOTH this test and the account-service backend parity test; drift on
// either side fails CI rather than on-device at /paymaster/sponsor or /bundler/deploy.
const EXPECTED_SPONSOR_FINGERPRINT: Hex =
  "0x0f63d8034a723ba3b141ed26eda7ab966e268c9ee54150f8f0a03a1a03606fc9"
const EXPECTED_DEPLOY_CANONICAL_HASH: Hex =
  "0xaafae41182fdefb0af836c3b506e127c7f229f33360c66de1139f4b0316f09d8"

describe("account-service preimages", () => {
  it("builds the five service-namespaced preimages, lowercasing hex", () => {
    expect(ATTEST_KEY_PREIMAGE("KeyId123")).toBe("OBSIDION_ACCT_AUTH_V1:ATTEST:KeyId123")
    expect(DOMAIN_SIGN_PREIMAGE("0xAB", "0xCd")).toBe("OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:0xab:0xcd")
    expect(PAYMASTER_SPONSOR_PREIMAGE("0xFF")).toBe("OBSIDION_ACCT_AUTH_V1:SPONSOR:0xff")
    expect(BUNDLER_DEPLOY_PREIMAGE("0xFF")).toBe("OBSIDION_ACCT_AUTH_V1:DEPLOY:0xff")
    expect(BUNDLER_BUNDLE_PREIMAGE("0xFF")).toBe("OBSIDION_ACCT_AUTH_V1:BUNDLE:0xff")
  })
})

describe("account-service preimage parity (pinned)", () => {
  it("sponsorRequestFingerprint matches the pinned vector", () => {
    expect(sponsorRequestFingerprint(FIXED_OP)).toBe(EXPECTED_SPONSOR_FINGERPRINT)
  })

  it("deployCanonicalHash matches the pinned vector", () => {
    expect(deployCanonicalHash(FIXED_DEPLOY)).toBe(EXPECTED_DEPLOY_CANONICAL_HASH)
  })

  it("the sponsor fingerprint ignores paymasterAndData + signature", () => {
    const withStuff: UserOpJson = { ...FIXED_OP, paymasterAndData: "0xabcd", signature: "0xdead" }
    expect(sponsorRequestFingerprint(withStuff)).toBe(sponsorRequestFingerprint(FIXED_OP))
  })
})

describe("AccountServiceClient HTTP", () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock)
    fetchMock.mockReset()
  })
  afterEach(() => vi.unstubAllGlobals())

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })

  it("gates /paymaster/sponsor with the assertion header and returns the canonical op", async () => {
    const sponsored = {
      userOp: { ...FIXED_OP, paymasterAndData: "0xbeef" },
      userOpHash: "0xhash",
      validUntil: "999",
      validAfter: "0",
    }
    fetchMock.mockResolvedValueOnce(json(sponsored))

    const client = new AccountServiceClient("https://as.example.com/", { assertionProvider })
    const out = await client.sponsor({ keyId: "k1", userOp: FIXED_OP })

    expect(out).toEqual(sponsored)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://as.example.com/paymaster/sponsor")
    expect(init.method).toBe("POST")
    expect(init.headers["x-app-attest-assertion"]).toBe("test-assertion")
    expect(JSON.parse(init.body)).toEqual({ keyId: "k1", userOp: FIXED_OP })
  })

  it("skips assertion generation in account-service test mode", async () => {
    fetchMock.mockResolvedValueOnce(
      json({ userOp: FIXED_OP, userOpHash: "0xhash", validUntil: "999", validAfter: "0" }),
    )

    const client = new AccountServiceClient("https://as.example.com", { testMode: true })
    await client.sponsor({ keyId: "k1", userOp: FIXED_OP })

    const [, init] = fetchMock.mock.calls[0]
    expect(init.headers["x-app-attest-assertion"]).toBeUndefined()
  })

  it("relays /attest/key WITHOUT an assertion header", async () => {
    fetchMock.mockResolvedValueOnce(json({ keyId: "k1" }, 201))
    const client = new AccountServiceClient("https://as.example.com", { assertionProvider })
    await client.registerKey({ keyId: "k1", attestation: "att" })
    const [, init] = fetchMock.mock.calls[0]
    expect(init.headers["x-app-attest-assertion"]).toBeUndefined()
    expect(JSON.parse(init.body)).toEqual({ keyId: "k1", attestation: "att" })
  })

  it("surfaces a 409 as a typed AccountServiceError carrying the status", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "name already registered" }, 409))
    const client = new AccountServiceClient("https://as.example.com", { assertionProvider })
    const err = await client.sponsor({ keyId: "k1", userOp: FIXED_OP }).catch((e) => e)
    expect(err).toBeInstanceOf(AccountServiceError)
    expect(err).toMatchObject({ status: 409, name: "AccountServiceError" })
  })
})
