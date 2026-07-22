import { describe, expect, it, vi } from "vitest"
import {
  decodeAbiParameters,
  decodeFunctionData,
  parseAbiParameters,
  slice,
  type Address,
  type Hex,
  zeroAddress,
} from "viem"
import {
  OxideAccountAbi,
  encodeAddAuthKey,
  encodeExecuteBatch,
  encodeSetData,
  encodeUserSignup,
  signK1UserOpHash,
  type DomainAuthArg,
  type UserArg,
} from "@oxide/l1-contracts"

import {
  resumeOxideRegistration,
  runOxideRegistration,
  startOxideRegistrationSession,
  type OxideAsyncRegistrationDeps,
  type OxideRegistrationDeps,
  type PendingRegistrationStoreLike,
} from "../../../src/platform/oxide/oxideRegistration"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import {
  AccountServiceError,
  type UserOpJson,
} from "../../../src/platform/accountService/AccountServiceClient"
import { deriveBootstrapKey, deriveStealthKey } from "../../../src/platform/oxide/oxideAccountKeys"
import { composeWireNameHash } from "@obsidion/front-core"
import { buildXmtpBinding, deriveXmtpSigner, verifyXmtpBinding } from "@obsidion/sdk"
import { XMTP_KV_KEY } from "@obsidion/core/oxide"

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
// The value the sponsor returns AND the local reader re-derives — equal, so signing proceeds.
// A real 32-byte hash: the k1 signer actually hashes it (unlike the old WebAuthn mock).
const USER_OP_HASH = `0x${"ab".repeat(32)}` as Hex
// A valid 65-byte hex domain signature. Must be real hex (not a DOMAIN_SIG placeholder) because the
// XMTP-publish tests decode the batch callData, which requires every embedded field to be hex.
const DOMAIN_SIG = `0x${"ce".repeat(65)}` as Hex
const AUTH_KEY_ENTRY = { key: R1KEY, metadata: "0x" as Hex }
const CANONICAL_OP: UserOpJson = {
  sender: OXIDE_ACCOUNT,
  nonce: "0",
  // Deliberately NOT our local callData: the client must adopt only paymasterAndData.
  callData: "0xf00d",
  initCode: "0x",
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
    deploy: vi.fn(async () => ({ account: OXIDE_ACCOUNT, deployed: true })),
    signDomain: vi.fn(async () => ({ signature: DOMAIN_SIG as Hex, nonce: "1", deadline: "999" })),
    sponsor: vi.fn(async () => ({
      userOp: CANONICAL_OP,
      userOpHash: USER_OP_HASH,
      validUntil: "1",
      validAfter: "0",
    })),
    bundle: vi.fn(async () => ({ success: true })),
  }
  const l1 = {
    predictAccountAddress: vi.fn(async () => OXIDE_ACCOUNT),
    getAccountNonce: vi.fn(async () => 0n),
    readUserAddress,
    // The local re-derivation equals the sponsor's hash → the client signs.
    getUserOpHash: vi.fn(async () => USER_OP_HASH),
    getAuthKeys: vi.fn(async () => [AUTH_KEY_ENTRY]),
  }
  const attest = { ensureRegisteredKey: vi.fn(async () => "k1") }
  const deps = {
    tag: "alice",
    env: {
      registry: REGISTRY,
      factory: FACTORY,
      entryPoint: ENTRYPOINT,
      ensDomain: "oxidestaging.eth",
      resolver: RESOLVER,
      rollupVersion: 3n,
      l1ChainId: 11155111,
    },
    masterSecret: SECRET,
    l2Address: L2_ADDRESS,
    accountService,
    attest,
    r1Key: R1KEY,
    l1,
    sleep: async () => {},
  } as unknown as OxideRegistrationDeps
  return { deps, accountService, l1, attest }
}

/** The exact k1 signature the flow produces for a given userOpHash (bootstrap key over the hash). */
async function expectedK1Signature(hash: Hex): Promise<Hex> {
  return signK1UserOpHash(deriveBootstrapKey(SECRET), hash)
}

const CHAIN_ID = 11155111

/** The setData call the flow appends, publishing the XMTP binding for `account`. */
function expectedSetDataCall(secret: { toString(): string }, account: Address) {
  const xmtpMaterial = deriveXmtpSigner(secret.toString() as Hex)
  const binding = buildXmtpBinding({ xmtpMaterial, account, chainId: CHAIN_ID })
  return { target: account, value: 0n, data: encodeSetData(XMTP_KV_KEY, binding) }
}

/** Decode the trailing setData call (key + value) out of the sponsored executeBatch callData. */
function extractSetData(callData: Hex): { key: Hex; value: Hex } {
  const [, executionData] = decodeFunctionData({ abi: OxideAccountAbi, data: callData }).args as [
    Hex,
    Hex,
  ]
  const [calls] = decodeAbiParameters(
    parseAbiParameters("(address target,uint256 value,bytes data)[]"),
    executionData,
  ) as [readonly { target: Address; value: bigint; data: Hex }[]]
  const inner = decodeFunctionData({ abi: OxideAccountAbi, data: calls[calls.length - 1].data })
  return { key: inner.args[0] as Hex, value: inner.args[1] as Hex }
}

describe("runOxideRegistration — happy path (with r1 key: popup-free batch)", () => {
  it("drives attest → deploy → domain/sign → sponsor → k1-sign → bundle and registers", async () => {
    const { deps, accountService } = makeDeps()
    const result = await runOxideRegistration(deps)

    expect(result).toEqual({
      status: "registered",
      name: "alice.oxidestaging.eth",
      oxideAccount: OXIDE_ACCOUNT,
    })

    // Phase 1: idempotent deploy carries only the bootstrap address (no r1 key, no upgrade sig).
    expect(accountService.deploy).toHaveBeenCalledWith({
      keyId: "k1",
      bootstrap: expect.stringMatching(/^0x[0-9a-fA-F]{40}$/),
    })

    // The bundled op is signed with a 65-byte k1 signature over the locally-recomputed hash —
    // no WebAuthn ceremony anywhere in the flow.
    expect(accountService.bundle).toHaveBeenCalledWith({
      keyId: "k1",
      userOpHash: USER_OP_HASH,
      userOp: expect.objectContaining({
        paymasterAndData: "0xbeef",
        signature: await expectedK1Signature(USER_OP_HASH),
      }),
    })
  })

  it("composes a three-call batch (userSignup + addAuthKey + setData) and post-checks the key", async () => {
    const { deps, accountService, l1 } = makeDeps()
    await runOxideRegistration(deps)

    const nameHash = composeWireNameHash("alice", "oxidestaging.eth")
    const stealth = deriveStealthKey(SECRET)
    const expectedUser: UserArg = {
      nameHash,
      l2Address: L2_ADDRESS,
      rollupVersion: 3n,
      stealthPublicKey: stealth.publicKey,
      resolver: RESOLVER,
    }
    const expectedDomainAuth: DomainAuthArg = { nonce: 1n, deadline: 999n, signature: DOMAIN_SIG }
    const expectedCallData = encodeExecuteBatch([
      { target: REGISTRY, value: 0n, data: encodeUserSignup(expectedUser, expectedDomainAuth) },
      { target: OXIDE_ACCOUNT, value: 0n, data: encodeAddAuthKey(R1KEY, "0x") },
      expectedSetDataCall(SECRET, OXIDE_ACCOUNT),
    ])

    expect(accountService.sponsor).toHaveBeenCalledWith({
      keyId: "k1",
      userOp: expect.objectContaining({ callData: expectedCallData, paymasterAndData: "0x" }),
    })
    // Post-verify confirms the r1 key landed.
    expect(l1.getAuthKeys).toHaveBeenCalledWith(OXIDE_ACCOUNT)
  })

  it("publishes a verifiable XMTP binding under the pinned key for the account", async () => {
    const { deps, accountService } = makeDeps()
    await runOxideRegistration(deps)

    const callData = (accountService.sponsor.mock.calls[0][0] as { userOp: UserOpJson }).userOp
      .callData as Hex
    const { key, value } = extractSetData(callData)
    expect(key.toLowerCase()).toBe(XMTP_KV_KEY.toLowerCase())
    // The published binding verifies for THIS account and recovers to the address the app's XMTP
    // client derives from the same secret (see the hex↔bigint parity guard in xmtpCrypto tests).
    const verified = await verifyXmtpBinding(value, { account: OXIDE_ACCOUNT, chainId: CHAIN_ID })
    expect(verified?.xmtpAddress).toBe(deriveXmtpSigner(SECRET.toString() as Hex).address)
  })

  it("raises the batch callGasLimit above the 300k default for the publish", async () => {
    const { deps, accountService } = makeDeps()
    await runOxideRegistration(deps)

    const op = (accountService.sponsor.mock.calls[0][0] as { userOp: UserOpJson }).userOp
    // accountGasLimits packs [verificationGasLimit(16) ‖ callGasLimit(16)].
    const callGasLimit = BigInt(slice(op.accountGasLimits as Hex, 16, 32))
    expect(callGasLimit).toBe(500_000n)
  })

  it("adopts ONLY the server paymasterAndData — bundles our op fields, not the server's", async () => {
    const { deps, accountService } = makeDeps()
    await runOxideRegistration(deps)
    const bundled = accountService.bundle.mock.calls[0][0] as { userOp: UserOpJson }
    // Our local callData is the real batch, never the server's "0xf00d".
    expect(bundled.userOp.callData).not.toBe("0xf00d")
    expect(bundled.userOp.paymasterAndData).toBe("0xbeef")
  })

  it("persists the stealth scalar before the gas-burning bundle", async () => {
    const persistStealthScalar = vi.fn(async () => {})
    const { deps } = makeDeps()
    await runOxideRegistration({ ...deps, persistStealthScalar })
    expect(persistStealthScalar).toHaveBeenCalledWith(deriveStealthKey(SECRET).scalar)
  })
})

describe("runOxideRegistration — no r1 key (k1-only, 2-call batch: userSignup + setData)", () => {
  it("composes [userSignup, setData], skipping addAuthKey and the auth-key post-check", async () => {
    const { deps, accountService, l1 } = makeDeps()
    const result = await runOxideRegistration({ ...deps, r1Key: undefined })
    expect(result.status).toBe("registered")

    const nameHash = composeWireNameHash("alice", "oxidestaging.eth")
    const stealth = deriveStealthKey(SECRET)
    const expectedCallData = encodeExecuteBatch([
      {
        target: REGISTRY,
        value: 0n,
        data: encodeUserSignup(
          {
            nameHash,
            l2Address: L2_ADDRESS,
            rollupVersion: 3n,
            stealthPublicKey: stealth.publicKey,
            resolver: RESOLVER,
          },
          { nonce: 1n, deadline: 999n, signature: DOMAIN_SIG },
        ),
      },
      expectedSetDataCall(SECRET, OXIDE_ACCOUNT),
    ])
    expect(accountService.sponsor).toHaveBeenCalledWith({
      keyId: "k1",
      userOp: expect.objectContaining({ callData: expectedCallData }),
    })
    expect(l1.getAuthKeys).not.toHaveBeenCalled()
  })
})

describe("runOxideRegistration — sponsor-response integrity", () => {
  it("aborts before signing when the local userOpHash differs from the server's (tampered op)", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.getUserOpHash.mockReset().mockResolvedValue(`0x${"cc".repeat(32)}` as Hex)
    await expect(runOxideRegistration(deps)).rejects.toThrow(/userOpHash does not match/i)
    expect(accountService.bundle).not.toHaveBeenCalled()
  })
})

describe("runOxideRegistration — factory reconciliation", () => {
  it("throws before signing when the deployed account differs from the predicted account", async () => {
    const { deps, accountService } = makeDeps()
    accountService.deploy.mockReset().mockResolvedValue({ account: OTHER_ACCOUNT, deployed: true })
    await expect(runOxideRegistration(deps)).rejects.toThrow(/factory is stale or wrong/i)
    expect(accountService.signDomain).not.toHaveBeenCalled()
    expect(accountService.sponsor).not.toHaveBeenCalled()
    expect(accountService.bundle).not.toHaveBeenCalled()
  })

  it("proceeds when the deployed account matches the predicted account", async () => {
    const { deps, accountService } = makeDeps()
    const result = await runOxideRegistration(deps)
    expect(result.status).toBe("registered")
    expect(accountService.signDomain).toHaveBeenCalled()
  })
})

describe("runOxideRegistration — resume + contention", () => {
  it("short-circuits to registered when the name already resolves to our account", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset().mockResolvedValue(OXIDE_ACCOUNT)
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({ status: "registered", name: "alice.oxidestaging.eth", oxideAccount: OXIDE_ACCOUNT })
    expect(accountService.deploy).not.toHaveBeenCalled()
    expect(accountService.sponsor).not.toHaveBeenCalled()
  })

  it("returns taken when a different account already holds the name", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset().mockResolvedValue(OTHER_ACCOUNT)
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({ status: "taken" })
    expect(accountService.deploy).not.toHaveBeenCalled()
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
      name: "alice.oxidestaging.eth",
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
      name: "alice.oxidestaging.eth",
      oxideAccount: OXIDE_ACCOUNT,
    })
  })
})

// ─── async session + resume ──────────────────────────────────────────────────

const TERMINAL = new Set(["confirmed", "failed_taken", "failed_terminal"])

/** In-memory fake mirroring the store semantics the flows rely on (merge, terminal redaction). */
function makePendingStore(): PendingRegistrationStoreLike & {
  records: Map<string, PendingRegistrationRecord>
} {
  const records = new Map<string, PendingRegistrationRecord>()
  const upsert = async (
    account: string,
    patch: Partial<PendingRegistrationRecord>,
    fallback?: Omit<PendingRegistrationRecord, "account">,
  ) => {
    const key = account.toLowerCase()
    const existing = records.get(key)
    const next = existing
      ? ({ ...existing, ...patch, account } as PendingRegistrationRecord)
      : ({ ...(fallback as PendingRegistrationRecord), ...patch, account } as PendingRegistrationRecord)
    if (TERMINAL.has(next.phase)) {
      delete next.signedOp
      delete next.userOpHash
    }
    records.set(key, next)
    return next
  }
  return {
    records,
    upsert,
    close: (account, phase) => upsert(account, { phase }),
    current: () => {
      const open = [...records.values()].filter((r) => !TERMINAL.has(r.phase))
      return open.length ? open[open.length - 1] : null
    },
  }
}

const NAME_HASH_ALICE = composeWireNameHash("alice", "oxidestaging.eth")

function makeAsyncDeps(nowMs = 1_000_000_000_000) {
  const base = makeDeps()
  const pendingStore = makePendingStore()
  const status = vi.fn(async () => ({ deployed: true, registered: false }))
  const bundlerInfo = vi.fn(async () => ({
    bundlerEOA: OTHER_ACCOUNT,
    userOpGasFeesFloor: { maxFeePerGas: "2000000000", maxPriorityFeePerGas: "1000000000" },
  }))
  const accountService = {
    ...base.accountService,
    deploy: vi.fn(async () => ({
      account: OXIDE_ACCOUNT,
      deployed: false,
      pending: true,
      txHash: `0x${"77".repeat(32)}` as Hex,
    })),
    // Grant far in the future relative to the fake clock (seconds).
    sponsor: vi.fn(async () => ({
      userOp: CANONICAL_OP,
      userOpHash: USER_OP_HASH,
      validUntil: String(Math.floor(nowMs / 1000) + 14_400),
      validAfter: "0",
    })),
    status,
    bundlerInfo,
  }
  const deps = {
    ...(base.deps as unknown as Record<string, unknown>),
    accountService,
    pendingStore,
    now: () => nowMs,
  } as unknown as OxideAsyncRegistrationDeps
  return { ...base, deps, accountService, pendingStore, status, bundlerInfo }
}

function submittedRecord(nowMs: number, over: Partial<PendingRegistrationRecord> = {}): PendingRegistrationRecord {
  return {
    account: OXIDE_ACCOUNT,
    tag: "alice",
    name: "alice.oxidestaging.eth",
    nameHash: NAME_HASH_ALICE,
    l2Address: L2_ADDRESS,
    r1KeyUsed: true,
    phase: "submitted",
    signedOp: { ...CANONICAL_OP } as unknown as Record<string, string>,
    userOpHash: USER_OP_HASH,
    validUntil: Math.floor(nowMs / 1000) + 14_400,
    domainDeadline: Math.floor(nowMs / 1000) + 21_600,
    consecutiveExpiries: 0,
    startTime: nowMs,
    ...over,
  }
}

describe("startOxideRegistrationSession", () => {
  it("submits without any bundle POST and persists the signed record", async () => {
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)

    const result = await startOxideRegistrationSession(deps)
    expect(result).toEqual({
      status: "submitted",
      name: "alice.oxidestaging.eth",
      oxideAccount: OXIDE_ACCOUNT,
    })
    expect(accountService.deploy).toHaveBeenCalledWith(
      expect.objectContaining({ wait: false }),
    )
    expect(accountService.bundle).not.toHaveBeenCalled()

    const record = pendingStore.current()
    expect(record).toMatchObject({
      phase: "submitted",
      deployTxHash: `0x${"77".repeat(32)}`,
      deployKnownComplete: false,
      userOpHash: USER_OP_HASH,
      r1KeyUsed: true,
    })
    expect(record?.signedOp?.signature).toBe(await expectedK1Signature(USER_OP_HASH))
    expect(record?.validUntil).toBeGreaterThan(0)
    expect(record?.domainDeadline).toBe(999)
  })

  it("marks the deploy known-complete on a legacy-shaped (async-disabled) response", async () => {
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    accountService.deploy.mockResolvedValue({ account: OXIDE_ACCOUNT, deployed: true })

    await startOxideRegistrationSession(deps)
    expect(pendingStore.current()?.deployKnownComplete).toBe(true)
  })

  it("builds the op at/above the advertised gasFees floor", async () => {
    const { deps, accountService, l1 } = makeAsyncDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)

    await startOxideRegistrationSession(deps)
    const sentOp = accountService.sponsor.mock.calls[0][0].userOp as UserOpJson
    const tip = BigInt(slice(sentOp.gasFees as Hex, 0, 16))
    const maxFee = BigInt(slice(sentOp.gasFees as Hex, 16, 32))
    expect(tip).toBeGreaterThanOrEqual(1_000_000_000n)
    expect(maxFee).toBeGreaterThanOrEqual(2_000_000_000n)
  })

  it("rebuilds exactly once with the sponsor 400's required fee values", async () => {
    const { deps, accountService, l1 } = makeAsyncDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    accountService.bundlerInfo.mockResolvedValue({ bundlerEOA: OTHER_ACCOUNT })
    accountService.sponsor
      .mockRejectedValueOnce(
        new AccountServiceError(400, "below floor", {
          requiredMaxFeePerGas: "5000000000",
          requiredMaxPriorityFeePerGas: "3000000000",
        }),
      )
      .mockResolvedValue({
        userOp: CANONICAL_OP,
        userOpHash: USER_OP_HASH,
        validUntil: "99999999999",
        validAfter: "0",
      })

    const result = await startOxideRegistrationSession(deps)
    expect(result.status).toBe("submitted")
    expect(accountService.sponsor).toHaveBeenCalledTimes(2)
    const retried = accountService.sponsor.mock.calls[1][0].userOp as UserOpJson
    expect(BigInt(slice(retried.gasFees as Hex, 0, 16))).toBe(3_000_000_000n)
    expect(BigInt(slice(retried.gasFees as Hex, 16, 32))).toBe(5_000_000_000n)
  })
})

describe("resumeOxideRegistration", () => {
  it("returns idle with no open record", async () => {
    const { deps } = makeAsyncDeps()
    expect(await resumeOxideRegistration(deps)).toBe("idle")
  })

  it("closes confirmed when status reports registered", async () => {
    const { deps, pendingStore } = makeAsyncDeps()
    await pendingStore.upsert(OXIDE_ACCOUNT, {}, submittedRecord(1_000_000_000_000))
    ;(deps.accountService.status as ReturnType<typeof vi.fn>).mockResolvedValue({
      deployed: true,
      registered: true,
    })
    expect(await resumeOxideRegistration(deps)).toBe("confirmed")
    expect(pendingStore.records.get(OXIDE_ACCOUNT.toLowerCase())?.phase).toBe("confirmed")
  })

  it("re-POSTs the persisted op verbatim once deployed, then backs off to poll", async () => {
    const now = 1_000_000_000_000
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    await pendingStore.upsert(OXIDE_ACCOUNT, {}, submittedRecord(now))

    expect(await resumeOxideRegistration(deps)).toBe("pending")
    expect(accountService.bundle).toHaveBeenCalledTimes(1)
    const sent = accountService.bundle.mock.calls[0][0] as {
      userOp: UserOpJson
      userOpHash: Hex
      wait: boolean
    }
    expect(sent.userOp).toEqual(CANONICAL_OP)
    expect(sent.userOpHash).toBe(USER_OP_HASH)
    expect(sent.wait).toBe(false)
    expect(pendingStore.current()?.nextAttemptAt).toBeGreaterThan(now)
    // No mutating re-run: the domain claim + sponsor were not consulted.
    expect(accountService.signDomain).not.toHaveBeenCalled()
    expect(accountService.sponsor).not.toHaveBeenCalled()
  })

  it("treats a not_deployed 503 as retryable and keeps the record open", async () => {
    const now = 1_000_000_000_000
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    accountService.bundle.mockRejectedValue(
      new AccountServiceError(503, "not deployed", { reason: "not_deployed" }),
    )
    await pendingStore.upsert(OXIDE_ACCOUNT, {}, submittedRecord(now))

    expect(await resumeOxideRegistration(deps)).toBe("pending")
    expect(pendingStore.current()?.phase).toBe("submitted")
  })

  it("closes failed_taken when the Registry resolves the name to another account", async () => {
    const now = 1_000_000_000_000
    const { deps, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(OTHER_ACCOUNT)
    await pendingStore.upsert(OXIDE_ACCOUNT, {}, submittedRecord(now))

    expect(await resumeOxideRegistration(deps)).toBe("taken")
    const record = pendingStore.records.get(OXIDE_ACCOUNT.toLowerCase())
    expect(record?.phase).toBe("failed_taken")
    expect(record?.signedOp).toBeUndefined()
  })

  it("counts a genuine expiry and silently re-signs a fresh grant", async () => {
    const now = 1_000_000_000_000
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    await pendingStore.upsert(
      OXIDE_ACCOUNT,
      {},
      submittedRecord(now, { validUntil: Math.floor(now / 1000) - 10 }),
    )

    expect(await resumeOxideRegistration(deps)).toBe("pending")
    const record = pendingStore.current()
    expect(record?.consecutiveExpiries).toBe(1)
    expect(accountService.signDomain).toHaveBeenCalledTimes(1)
    expect(accountService.sponsor).toHaveBeenCalledTimes(1)
    expect(record?.signedOp?.signature).toBe(await expectedK1Signature(USER_OP_HASH))
    expect(record?.validUntil).toBe(Math.floor(now / 1000) + 14_400)
    // No bundle yet — the fresh op is submitted by the next tick, status-first.
    expect(accountService.bundle).not.toHaveBeenCalled()
  })
})
