import { beforeEach, describe, expect, it, vi } from "vitest"
import { sha256 } from "@aztec/foundation/crypto/sha256"

import {
  AccountServiceAttestClient,
  appAttestAssertionProvider,
  type AccountKeyStore,
} from "../../../src/platform/accountService/AccountServiceAttestClient"
import { AccountServiceClient, ATTEST_KEY_PREIMAGE, type UserOpJson } from "@obsidion/front-core"

const mockAppAttest = vi.hoisted(() => ({
  isSupported: () => true,
  generateKey: vi.fn(async () => "generated-key-id"),
  attestKey: vi.fn(async () => "attestation-blob"),
  generateAssertion: vi.fn(async () => "assertion"),
}))

vi.mock("../../../modules/app-attest", () => ({ AppAttest: mockAppAttest }))

function fakeKeyStore(initial: string | null = null): AccountKeyStore & { current: string | null } {
  let saved = initial
  return {
    getAccountKeyId: vi.fn(async () => saved),
    saveAccountKeyId: vi.fn(async (keyId: string) => {
      saved = keyId
    }),
    get current() {
      return saved
    },
  }
}

// The attestation must bind the ATTEST challenge, not an arbitrary hash.
const cdhFor = (keyId: string) =>
  Buffer.from(sha256(Buffer.from(ATTEST_KEY_PREIMAGE(keyId), "utf-8"))).toString("base64")

const MIN_OP: UserOpJson = {
  sender: "0x1111111111111111111111111111111111111111",
  nonce: "0",
  initCode: "0x",
  callData: "0x",
  accountGasLimits: `0x${"00".repeat(32)}`,
  preVerificationGas: "0",
  gasFees: `0x${"00".repeat(32)}`,
  paymasterAndData: "0x",
  signature: "0x",
}

beforeEach(() => {
  mockAppAttest.generateKey.mockClear()
  mockAppAttest.attestKey.mockClear()
  mockAppAttest.generateAssertion.mockClear()
})

describe("AccountServiceAttestClient", () => {
  it("registers a fresh key: generate → attest(ATTEST challenge) → POST /attest/key → persist", async () => {
    const registerKey = vi.fn(async () => ({ keyId: "generated-key-id" }))
    const store = fakeKeyStore(null)
    const attest = new AccountServiceAttestClient({ registerKey }, store)

    const keyId = await attest.ensureRegisteredKey()

    expect(keyId).toBe("generated-key-id")
    expect(mockAppAttest.generateKey).toHaveBeenCalledOnce()
    expect(mockAppAttest.attestKey).toHaveBeenCalledWith(
      "generated-key-id",
      cdhFor("generated-key-id"),
    )
    expect(registerKey).toHaveBeenCalledWith({
      keyId: "generated-key-id",
      attestation: "attestation-blob",
    })
    expect(store.saveAccountKeyId).toHaveBeenCalledWith("generated-key-id")
    expect(store.current).toBe("generated-key-id")
  })

  it("replays a previously registered keyId without generating or registering", async () => {
    const registerKey = vi.fn()
    const store = fakeKeyStore("existing-key")
    const attest = new AccountServiceAttestClient({ registerKey }, store)

    const keyId = await attest.ensureRegisteredKey()

    expect(keyId).toBe("existing-key")
    expect(mockAppAttest.generateKey).not.toHaveBeenCalled()
    expect(registerKey).not.toHaveBeenCalled()
    expect(store.saveAccountKeyId).not.toHaveBeenCalled()
  })

  it("uses a dummy key registration in account-service test mode", async () => {
    const registerKey = vi.fn(async () => ({ keyId: "local-account-service-test-key" }))
    const store = fakeKeyStore(null)
    const attest = new AccountServiceAttestClient({ registerKey }, store, { testMode: true })

    const keyId = await attest.ensureRegisteredKey()

    expect(keyId).toBe("local-account-service-test-key")
    expect(mockAppAttest.generateKey).not.toHaveBeenCalled()
    expect(mockAppAttest.attestKey).not.toHaveBeenCalled()
    expect(registerKey).toHaveBeenCalledWith({
      keyId: "local-account-service-test-key",
      attestation: "local-account-service-test-attestation",
    })
    expect(store.saveAccountKeyId).toHaveBeenCalledWith("local-account-service-test-key")
  })

  it("does not persist the keyId when registration fails", async () => {
    const registerKey = vi.fn(async () => {
      throw new Error("attestation rejected")
    })
    const store = fakeKeyStore(null)
    const attest = new AccountServiceAttestClient({ registerKey }, store)

    await expect(attest.ensureRegisteredKey()).rejects.toThrow("attestation rejected")
    expect(store.saveAccountKeyId).not.toHaveBeenCalled()
  })

  it("hands a registered keyId to a subsequent gated route", async () => {
    const registerKey = vi.fn(async () => ({ keyId: "generated-key-id" }))
    const attest = new AccountServiceAttestClient({ registerKey }, fakeKeyStore(null))
    const keyId = await attest.ensureRegisteredKey()

    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            accountGasLimits: MIN_OP.accountGasLimits,
            preVerificationGas: MIN_OP.preVerificationGas,
            gasFees: MIN_OP.gasFees,
            paymasterAndData: "0xbeef",
            validUntil: "0",
            validAfter: "0",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    )
    vi.stubGlobal("fetch", fetchMock)
    try {
      const client = new AccountServiceClient("https://as.example.com", {
        assertionProvider: appAttestAssertionProvider,
      })
      await client.sponsor({ keyId, userOp: MIN_OP })
      const [, init] = fetchMock.mock.calls[0]
      expect(JSON.parse(init.body).keyId).toBe(keyId)
      expect(init.headers["x-app-attest-assertion"]).toBe("assertion")
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
