import { describe, expect, it, vi } from "vitest"
import {
  concat,
  decodeAbiParameters,
  decodeFunctionData,
  encodeFunctionData,
  parseAbiParameters,
  slice,
  type Address,
  type Hex,
  zeroAddress,
} from "viem"
import {
  OxideAccountAbi,
  OxideAccountFactoryAbi,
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
} from "../../src/oxide/oxideRegistration"
import type { PendingRegistrationRecord } from "../../src/core/services/registration/PendingRegistrationStore"
import { AccountServiceError, type UserOpJson } from "../../src/oxide/accountServiceClient"
import { deriveBootstrapKey, deriveStealthKey } from "../../src/oxide/oxideAccountKeys"
import { composeWireNameHash } from "../../src/core/services/wireDomain"
import { buildXmtpBinding, deriveXmtpSigner, verifyXmtpBinding } from "@obsidion/sdk"
import { XMTP_KV_KEY } from "@obsidion/core/oxide"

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
    // Undeployed by default, so the batched op carries its own account creation.
    accountHasCode: vi.fn(async () => false),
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

/** The initCode that batches account creation into the op: factory ++ deploy(bootstrap). */
function expectedInitCode(): Hex {
  return concat([
    FACTORY,
    encodeFunctionData({
      abi: OxideAccountFactoryAbi,
      functionName: "deploy",
      args: [deriveBootstrapKey(SECRET).address],
    }),
  ])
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
  it("drives attest → domain/sign → sponsor → k1-sign → bundle and registers", async () => {
    const { deps, accountService } = makeDeps()
    const result = await runOxideRegistration(deps)

    expect(result).toEqual({
      status: "registered",
      name: "alice.oxidestaging.eth",
      oxideAccount: OXIDE_ACCOUNT,
      claim: { signature: DOMAIN_SIG, nonce: "1", deadline: "999" },
    })

    // Onboarding is ONE transaction: no separate deploy POST — account creation rides in initCode.
    expect(accountService.deploy).not.toHaveBeenCalled()

    // The bundled op is signed with a 65-byte k1 signature over the locally-recomputed hash —
    // no WebAuthn ceremony anywhere in the flow.
    expect(accountService.bundle).toHaveBeenCalledWith({
      keyId: "k1",
      userOpHash: USER_OP_HASH,
      userOp: expect.objectContaining({
        initCode: expectedInitCode(),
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

describe("runOxideRegistration — factory binding", () => {
  // The op's sender is predicted by CREATE2 from the SAME factory its initCode names, so a stale or
  // wrong factory can no longer produce a mismatched-but-valid op: the service allowlist rejects an
  // initCode that isn't its configured factory, and the EntryPoint enforces initCode-returns-sender
  // (AA14). Both bind at protocol level, so the flow carries no client-side reconciliation.
  it("names the configured factory in the op's initCode and sends the predicted account as sender", async () => {
    const { deps, accountService } = makeDeps()
    await runOxideRegistration(deps)

    const op = accountService.bundle.mock.calls[0][0].userOp as UserOpJson
    expect(op.initCode).toBe(expectedInitCode())
    expect(slice(op.initCode as Hex, 0, 20).toLowerCase()).toBe(FACTORY.toLowerCase())
    expect((op.sender as string).toLowerCase()).toBe(OXIDE_ACCOUNT.toLowerCase())
  })
})

describe("runOxideRegistration — resume + contention", () => {
  it("short-circuits to registered when the name already resolves to our account", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset().mockResolvedValue(OXIDE_ACCOUNT)
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({
      status: "registered",
      name: "alice.oxidestaging.eth",
      oxideAccount: OXIDE_ACCOUNT,
    })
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
    accountService.sponsor.mockRejectedValueOnce(
      new AccountServiceError(409, "name already registered"),
    )
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({ status: "taken" })
    expect(accountService.bundle).not.toHaveBeenCalled()
  })

  it("treats a sponsor 409 as registered when our own account already landed on-chain", async () => {
    const { deps, accountService, l1 } = makeDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValueOnce(zeroAddress).mockResolvedValue(OXIDE_ACCOUNT)
    accountService.sponsor.mockRejectedValueOnce(
      new AccountServiceError(409, "name already registered"),
    )
    const result = await runOxideRegistration(deps)
    expect(result).toEqual({
      status: "registered",
      name: "alice.oxidestaging.eth",
      oxideAccount: OXIDE_ACCOUNT,
      claim: { signature: DOMAIN_SIG, nonce: "1", deadline: "999" },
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
    accountService.bundle.mockRejectedValueOnce(
      new AccountServiceError(502, "sponsored op reverted"),
    )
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
      claim: { signature: DOMAIN_SIG, nonce: "1", deadline: "999" },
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
  }
  const deps = {
    ...(base.deps as unknown as Record<string, unknown>),
    accountService,
    pendingStore,
    now: () => nowMs,
  } as unknown as OxideAsyncRegistrationDeps
  return { ...base, deps, accountService, pendingStore, status }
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
  it("hands the signed op to the server before reporting submitted, and persists the record", async () => {
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)

    const result = await startOxideRegistrationSession(deps)
    expect(result).toEqual({
      status: "submitted",
      name: "alice.oxidestaging.eth",
      oxideAccount: OXIDE_ACCOUNT,
    })
    // Submit-only: the server journals the op and drives it, so success does not rest on this
    // device's record surviving. No separate deploy — the op carries its own creation.
    expect(accountService.deploy).not.toHaveBeenCalled()
    expect(accountService.bundle).toHaveBeenCalledTimes(1)
    expect(accountService.bundle.mock.calls[0][0]).toMatchObject({
      userOpHash: USER_OP_HASH,
      wait: false,
    })

    const record = pendingStore.current()
    expect(record).toMatchObject({
      phase: "submitted",
      userOpHash: USER_OP_HASH,
      r1KeyUsed: true,
    })
    // Stamped after the hand-off, so the first resume tick polls instead of re-POSTing.
    expect(record?.bundleSubmittedAt).toBeGreaterThan(0)
    expect(record?.signedOp?.initCode).toBe(expectedInitCode())
    expect(record?.signedOp?.signature).toBe(await expectedK1Signature(USER_OP_HASH))
    expect(record?.validUntil).toBeGreaterThan(0)
    expect(record?.domainDeadline).toBe(999)
  })

  it("omits account creation once the account exists, so a retry after a reverted signup is accepted", async () => {
    const { deps, accountService, l1 } = makeAsyncDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    // The account survived a signup that reverted in execution (or a lost name race).
    l1.accountHasCode.mockResolvedValue(true)

    await startOxideRegistrationSession(deps)
    const sponsored = accountService.sponsor.mock.calls[0][0].userOp as { initCode: string }
    expect(sponsored.initCode).toBe("0x")
  })

  it("builds the op at the deterministic defaults (no /bundler/info pre-fetch)", async () => {
    const { deps, accountService, l1 } = makeAsyncDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)

    await startOxideRegistrationSession(deps)
    const sentOp = accountService.sponsor.mock.calls[0][0].userOp as UserOpJson
    // Exactly the vendored buildUserOp defaults (which equal the server userOp floor defaults) —
    // deterministic so a post-crash resume reproduces the same sponsor fingerprint.
    expect(BigInt(slice(sentOp.gasFees as Hex, 0, 16))).toBe(1_000_000_000n)
    expect(BigInt(slice(sentOp.gasFees as Hex, 16, 32))).toBe(2_000_000_000n)
    // The flow must NOT consult /bundler/info — that read could differ between session and resume.
    expect((accountService as { bundlerInfo?: unknown }).bundlerInfo).toBeUndefined()
  })

  it("rebuilds exactly once with the sponsor 400's required fee values", async () => {
    const { deps, accountService, l1 } = makeAsyncDeps()
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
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

  it("treats a not_deployed 503 as retryable, keeps the record open, and does not count it as an expiry", async () => {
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
    // A transient error must not escalate the badge.
    expect(pendingStore.current()?.consecutiveExpiries).toBe(0)
  })

  it("re-POSTs the op while the account is still undeployed — creation rides in its initCode", async () => {
    const now = 1_000_000_000_000
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    accountService.status.mockResolvedValue({ deployed: false, registered: false })
    await pendingStore.upsert(OXIDE_ACCOUNT, {}, submittedRecord(now, { bundleSubmittedAt: now - 120_000 }))

    expect(await resumeOxideRegistration(deps)).toBe("pending")
    expect(accountService.deploy).not.toHaveBeenCalled()
    expect(accountService.bundle).toHaveBeenCalledWith(expect.objectContaining({ wait: false }))
    expect(pendingStore.current()?.bundleSubmittedAt).toBe(now)
  })

  it("serializes concurrent resumes so a forced retry can't double-submit the op", async () => {
    const now = 1_000_000_000_000
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    accountService.status.mockResolvedValue({ deployed: false, registered: false })
    await pendingStore.upsert(OXIDE_ACCOUNT, {}, submittedRecord(now, { bundleSubmittedAt: now - 120_000 }))

    // A background tick and a user-forced "Retry now" fire together. The second runs after the
    // first stamps bundleSubmittedAt=now, so its staleness gate is closed → one bundle POST only.
    await Promise.all([resumeOxideRegistration(deps), resumeOxideRegistration(deps, { force: true })])
    expect(accountService.bundle).toHaveBeenCalledTimes(1)
  })

  it("no-ops a queued resume whose deps were built for a since-replaced record", async () => {
    const now = 1_000_000_000_000
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    // Current record is a DIFFERENT registration (a reclaim's fresh name) than the deps were built
    // for; the tick must not drive it with the stale snapshot.
    await pendingStore.upsert(
      OXIDE_ACCOUNT,
      {},
      submittedRecord(now, { nameHash: composeWireNameHash("bob", "oxidestaging.eth") }),
    )

    const outcome = await resumeOxideRegistration(deps, {
      expectedRecord: { account: OXIDE_ACCOUNT, nameHash: NAME_HASH_ALICE },
    })
    expect(outcome).toBe("pending")
    expect(accountService.status).not.toHaveBeenCalled()
    expect(accountService.deploy).not.toHaveBeenCalled()
  })

  it("re-signs a crashed-mid-session record (no signedOp, no validUntil) instead of wedging", async () => {
    const now = 1_000_000_000_000
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    // The session persisted the record but died before the signed-op upsert.
    await pendingStore.upsert(
      OXIDE_ACCOUNT,
      {},
      submittedRecord(now, { signedOp: undefined, userOpHash: undefined, validUntil: undefined }),
    )

    expect(await resumeOxideRegistration(deps)).toBe("pending")
    const record = pendingStore.current()
    // Reached the re-sign path (not a transient backoff), producing a fresh signed op…
    expect(accountService.signDomain).toHaveBeenCalledTimes(1)
    expect(accountService.sponsor).toHaveBeenCalledTimes(1)
    expect(record?.signedOp?.signature).toBe(await expectedK1Signature(USER_OP_HASH))
    // …but a never-signed crash record is not a grant expiry, so the counter stays 0.
    expect(record?.consecutiveExpiries).toBe(0)
  })

  it("polls without re-POSTing while a recently-submitted op is still mining", async () => {
    const now = 1_000_000_000_000
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    await pendingStore.upsert(OXIDE_ACCOUNT, {}, submittedRecord(now, { bundleSubmittedAt: now - 10_000 }))

    expect(await resumeOxideRegistration(deps)).toBe("pending")
    // A 10s-old submission is still mining — no duplicate handleOps.
    expect(accountService.bundle).not.toHaveBeenCalled()
  })

  it("re-POSTs once a submitted op is stale enough to be considered dropped", async () => {
    const now = 1_000_000_000_000
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    await pendingStore.upsert(OXIDE_ACCOUNT, {}, submittedRecord(now, { bundleSubmittedAt: now - 120_000 }))

    expect(await resumeOxideRegistration(deps)).toBe("pending")
    expect(accountService.bundle).toHaveBeenCalledTimes(1)
    expect(pendingStore.current()?.bundleSubmittedAt).toBe(now)
  })

  it("forces a re-sign on a success:false 502 (op mined but reverted, nonce consumed)", async () => {
    const now = 1_000_000_000_000
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    accountService.bundle.mockRejectedValueOnce(
      new AccountServiceError(502, "sponsored op reverted on-chain", {
        success: false,
        txHash: `0x${"99".repeat(32)}`,
      }),
    )
    await pendingStore.upsert(OXIDE_ACCOUNT, {}, submittedRecord(now))

    // First tick: 502 success:false drops the dead op and counts the failed cycle.
    expect(await resumeOxideRegistration(deps)).toBe("pending")
    const afterFirst = pendingStore.current()
    expect(afterFirst?.signedOp).toBeUndefined()
    expect(afterFirst?.consecutiveExpiries).toBe(1)

    // Next tick has no signed op → re-signs rather than re-POSTing the dead op.
    expect(await resumeOxideRegistration(deps)).toBe("pending")
    expect(accountService.signDomain).toHaveBeenCalledTimes(1)
    expect(accountService.sponsor).toHaveBeenCalledTimes(1)
    // The re-sign didn't double-count (the op was already cleared).
    expect(pendingStore.current()?.consecutiveExpiries).toBe(1)
  })

  it("re-signs on a grant_expired 409 even while its own clock still thinks the grant is live", async () => {
    const now = 1_000_000_000_000
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    accountService.bundle.mockRejectedValueOnce(
      new AccountServiceError(409, "the sponsorship window lapsed before the op mined; re-sign", {
        reason: "grant_expired",
      }),
    )
    // validUntil far in the future by THIS device's clock — only the server knows it lapsed,
    // because it decides expiry in L1 block time.
    await pendingStore.upsert(
      OXIDE_ACCOUNT,
      {},
      submittedRecord(now, { validUntil: Math.floor(now / 1000) + 86_400 }),
    )

    expect(await resumeOxideRegistration(deps)).toBe("pending")
    const afterFirst = pendingStore.current()
    // The dead op is dropped rather than re-POSTed until the device clock catches up.
    expect(afterFirst?.signedOp).toBeUndefined()
    expect(afterFirst?.consecutiveExpiries).toBe(1)

    expect(await resumeOxideRegistration(deps)).toBe("pending")
    expect(accountService.sponsor).toHaveBeenCalledTimes(1)
  })

  it("honors the nextAttemptAt backoff gate unless forced", async () => {
    const now = 1_000_000_000_000
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
    await pendingStore.upsert(OXIDE_ACCOUNT, {}, submittedRecord(now, { nextAttemptAt: now + 30_000 }))

    // Backoff not elapsed → no work, no status read.
    expect(await resumeOxideRegistration(deps)).toBe("pending")
    expect(accountService.status).not.toHaveBeenCalled()

    // A forced (user-tapped) retry bypasses the gate.
    expect(await resumeOxideRegistration(deps, { force: true })).toBe("pending")
    expect(accountService.status).toHaveBeenCalledTimes(1)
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

  it("re-sign on the resume path also converges through the sponsor 400 fee-floor rebuild", async () => {
    const now = 1_000_000_000_000
    const { deps, accountService, pendingStore, l1 } = makeAsyncDeps(now)
    l1.readUserAddress.mockReset()
    l1.readUserAddress.mockResolvedValue(zeroAddress)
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
        validUntil: String(Math.floor(now / 1000) + 14_400),
        validAfter: "0",
      })
    await pendingStore.upsert(
      OXIDE_ACCOUNT,
      {},
      submittedRecord(now, { validUntil: Math.floor(now / 1000) - 10 }),
    )

    expect(await resumeOxideRegistration(deps)).toBe("pending")
    // The re-sign rebuilt once at the required values and produced a fresh signed op.
    expect(accountService.sponsor).toHaveBeenCalledTimes(2)
    const retried = accountService.sponsor.mock.calls[1][0].userOp as UserOpJson
    expect(BigInt(slice(retried.gasFees as Hex, 16, 32))).toBe(5_000_000_000n)
    expect(pendingStore.current()?.signedOp?.signature).toBe(await expectedK1Signature(USER_OP_HASH))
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
