import { describe, expect, it, vi } from "vitest"
import { type Address, type Hex, zeroAddress } from "viem"
import {
  encodeExecuteBatch,
  encodeUserOpSignature,
  encodeUserSignup,
  type DomainAuthArg,
  type UserArg,
  type WebAuthnAuthArg,
} from "@oxide/l1-contracts"

import {
  runOxideRegistration,
  type OxideRegistrationDeps,
} from "../../../src/platform/oxide/oxideRegistration"
import {
  AccountServiceError,
  type UserOpJson,
} from "../../../src/platform/accountService/AccountServiceClient"
import { deriveStealthKey } from "../../../src/platform/oxide/oxideAccountKeys"
import { composeWireNameHash } from "../../../src/platform/oxide/wireDomain"

// AccountServiceClient (imported for AccountServiceError/UserOpJson) transitively
// pulls in modules/app-attest → expo; the orchestration never calls AppAttest
// directly (it uses the injected account-service fakes), so stub the module out.
vi.mock("../../../modules/app-attest", () => ({
  AppAttest: {
    isSupported: () => false,
    generateKey: vi.fn(),
    attestKey: vi.fn(),
    generateAssertion: vi.fn(async () => ""),
  },
}))

const OXIDE_ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
const OTHER_ACCOUNT = "0x00000000000000000000000000000000000000bb" as Address
const REGISTRY = "0x0000000000000000000000000000000000000001" as Address
const FACTORY = "0x0000000000000000000000000000000000000002" as Address
const ENTRYPOINT = "0x0000000000000000000000000000000000000003" as Address
const RESOLVER = "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871" as Address
const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex
const SECRET = { toString: () => `0x${"11".repeat(32)}` }

const R1KEY = { qx: `0x${"33".repeat(32)}` as Hex, qy: `0x${"44".repeat(32)}` as Hex }
const WEBAUTHN_AUTH: WebAuthnAuthArg = {
  r: `0x${"55".repeat(32)}`,
  s: `0x${"66".repeat(32)}`,
  challengeIndex: 23n,
  typeIndex: 1n,
  authenticatorData: `0x${"77".repeat(37)}`,
  clientDataJSON: `{"type":"webauthn.get","challenge":"AAAA"}`,
}
const CANONICAL_OP: UserOpJson = {
  sender: OXIDE_ACCOUNT,
  nonce: "0",
  initCode: "0x",
  callData: "0xf00d",
  accountGasLimits: `0x${"00".repeat(32)}`,
  preVerificationGas: "0",
  gasFees: `0x${"00".repeat(32)}`,
  paymasterAndData: "0xbeef",
  signature: "0x",
}

function makeDeps() {
  const readUserAddress = vi.fn<[Address, Hex], Promise<Address>>()
  readUserAddress.mockResolvedValueOnce(zeroAddress).mockResolvedValue(OXIDE_ACCOUNT)
  const accountService = {
    bootstrap: vi.fn(async () => ({ account: OXIDE_ACCOUNT, deployed: true })),
    signDomain: vi.fn(async () => ({ signature: "0xsig" as Hex, nonce: "1", deadline: "999" })),
    sponsor: vi.fn(async () => ({
      userOp: CANONICAL_OP,
      userOpHash: "0xhash" as Hex,
      validUntil: "1",
      validAfter: "0",
    })),
    bundle: vi.fn(async () => ({ success: true })),
  }
  const webAuthn = { getR1Key: vi.fn(() => R1KEY), sign: vi.fn(async () => WEBAUTHN_AUTH) }
  const l1 = {
    predictAccountAddress: vi.fn(async () => OXIDE_ACCOUNT),
    getAccountNonce: vi.fn(async () => 0n),
    readUserAddress,
  }
  const attest = { ensureRegisteredKey: vi.fn(async () => "k1") }
  const deps = {
    tag: "alice",
    env: {
      registry: REGISTRY,
      factory: FACTORY,
      entryPoint: ENTRYPOINT,
      ensDomain: "oxidedev.eth",
      resolver: RESOLVER,
      rollupVersion: 3n,
      l1ChainId: 11155111,
    },
    masterSecret: SECRET,
    l2Address: L2_ADDRESS,
    accountService,
    attest,
    webAuthn,
    l1,
    sleep: async () => {},
  } as unknown as OxideRegistrationDeps
  return { deps, accountService, webAuthn, l1, attest }
}

describe("runOxideRegistration — happy path", () => {
  it("drives attest → bootstrap → domain/sign → sponsor → webauthn → bundle and registers", async () => {
    const { deps, accountService, webAuthn } = makeDeps()
    const result = await runOxideRegistration(deps)

    expect(result).toEqual({
      status: "registered",
      name: "alice.oxidedev.eth",
      oxideAccount: OXIDE_ACCOUNT,
    })

    // Phase 1: bootstrap carries the passkey R1 key + a bootstrap-signed upgrade.
    expect(accountService.bootstrap).toHaveBeenCalledWith(
      expect.objectContaining({
        keyId: "k1",
        r1Key: R1KEY,
        metadata: "0x",
        bootstrap: expect.stringMatching(/^0x[0-9a-fA-F]{40}$/),
        upgradeSignature: expect.stringMatching(/^0x[0-9a-fA-F]+$/),
      }),
    )

    // The sponsored op is signed with the WebAuthn auth over the sponsor's userOpHash.
    expect(webAuthn.sign).toHaveBeenCalledWith("0xhash")
    expect(accountService.bundle).toHaveBeenCalledWith({
      keyId: "k1",
      userOp: { ...CANONICAL_OP, signature: encodeUserOpSignature(0n, WEBAUTHN_AUTH) },
      userOpHash: "0xhash",
    })
  })

  it("composes a single userSignup call to the Registry with the full User record", async () => {
    const { deps, accountService } = makeDeps()
    await runOxideRegistration(deps)

    const nameHash = composeWireNameHash("alice", "oxidedev.eth")
    const stealth = deriveStealthKey(SECRET)
    const expectedUser: UserArg = {
      nameHash,
      l2Address: L2_ADDRESS,
      rollupVersion: 3n,
      stealthPublicKey: stealth.publicKey,
      resolver: RESOLVER,
    }
    const expectedDomainAuth: DomainAuthArg = { nonce: 1n, deadline: 999n, signature: "0xsig" }
    const expectedCallData = encodeExecuteBatch([
      { target: REGISTRY, value: 0n, data: encodeUserSignup(expectedUser, expectedDomainAuth) },
    ])

    expect(accountService.sponsor).toHaveBeenCalledWith({
      keyId: "k1",
      userOp: expect.objectContaining({ callData: expectedCallData, paymasterAndData: "0x" }),
    })
  })

  it("persists the stealth scalar before the gas-burning bundle", async () => {
    const persistStealthScalar = vi.fn(async () => {})
    const { deps } = makeDeps()
    await runOxideRegistration({ ...deps, persistStealthScalar })
    expect(persistStealthScalar).toHaveBeenCalledWith(deriveStealthKey(SECRET).scalar)
  })
})

describe("runOxideRegistration — resume + contention", () => {
  it("short-circuits to registered when the name already resolves to our account", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset().mockResolvedValue(OXIDE_ACCOUNT)
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({ status: "registered", name: "alice.oxidedev.eth", oxideAccount: OXIDE_ACCOUNT })
    expect(accountService.bootstrap).not.toHaveBeenCalled()
    expect(accountService.sponsor).not.toHaveBeenCalled()
  })

  it("returns taken when a different account already holds the name", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset().mockResolvedValue(OTHER_ACCOUNT)
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({ status: "taken" })
    expect(accountService.bootstrap).not.toHaveBeenCalled()
  })

  it("continues to signup when bootstrap 409s (already upgraded on retry)", async () => {
    const { deps, accountService } = makeDeps()
    accountService.bootstrap.mockRejectedValueOnce(new AccountServiceError(409, "already upgraded"))
    const result = await runOxideRegistration(deps)
    expect(result.status).toBe("registered")
    expect(accountService.signDomain).toHaveBeenCalled()
    expect(accountService.bundle).toHaveBeenCalled()
  })
})

describe("runOxideRegistration — failure mapping", () => {
  it("maps a sponsor 409 to taken when a different account already holds the name on-chain", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValueOnce(zeroAddress).mockResolvedValue(OTHER_ACCOUNT)
    accountService.sponsor.mockRejectedValueOnce(new AccountServiceError(409, "name already registered"))
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({ status: "taken" })
    expect(accountService.bundle).not.toHaveBeenCalled()
  })

  it("treats a sponsor 409 as registered when our own account already landed on-chain", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValueOnce(zeroAddress).mockResolvedValue(OXIDE_ACCOUNT)
    accountService.sponsor.mockRejectedValueOnce(new AccountServiceError(409, "name already registered"))
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({
      status: "registered",
      name: "alice.oxidedev.eth",
      oxideAccount: OXIDE_ACCOUNT,
    })
    expect(accountService.bundle).not.toHaveBeenCalled()
  })

  it("re-throws a sponsor 409 as transient when the name is still unclaimed on-chain", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset().mockResolvedValue(zeroAddress)
    accountService.sponsor.mockRejectedValueOnce(
      new AccountServiceError(409, "a sponsorship for this device/name is in flight"),
    )
    await expect(runOxideRegistration(deps)).rejects.toBeInstanceOf(AccountServiceError)
    expect(accountService.bundle).not.toHaveBeenCalled()
  })

  it("propagates a bundle failure (onboarding not marked complete)", async () => {
    const { deps, accountService } = makeDeps()
    accountService.bundle.mockRejectedValueOnce(new AccountServiceError(502, "sponsored op reverted"))
    await expect(runOxideRegistration(deps)).rejects.toBeInstanceOf(AccountServiceError)
  })

  it("throws if the Registry does not resolve to our account after bundling", async () => {
    const { deps, l1 } = makeDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValueOnce(zeroAddress).mockResolvedValue(OTHER_ACCOUNT)
    await expect(runOxideRegistration(deps)).rejects.toThrow(/Registry resolves/)
  })

  it("polls the post-verify read and registers once a lagging reader catches up", async () => {
    const { deps, l1 } = makeDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress
      .mockResolvedValueOnce(zeroAddress) // pre-check: not yet registered
      .mockResolvedValueOnce(zeroAddress) // post-verify attempt 0: RPC still lagging the block
      .mockResolvedValue(OXIDE_ACCOUNT) // attempt 1: caught up
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({
      status: "registered",
      name: "alice.oxidedev.eth",
      oxideAccount: OXIDE_ACCOUNT,
    })
  })
})
