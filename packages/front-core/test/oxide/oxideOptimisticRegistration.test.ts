import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  decodeAbiParameters,
  decodeFunctionData,
  parseAbiParameters,
  slice,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from "viem"
import {
  AccountRegistryAbi,
  DUMMY_K1_SIGNATURE,
  OxideAccountAbi,
  encodeAccountInitCode,
  type UserArg,
} from "@oxide/l1-contracts"
import { deriveXmtpSigner, verifyXmtpBinding } from "@obsidion/sdk"
import { XMTP_KV_KEY } from "@obsidion/core/oxide"

import {
  startOxideRegistrationSession,
  resumeOxideRegistration,
  CONFIRMING_WINDOW_MS,
  RESUME_TRANSIENT_RETRY_MS,
  SUBMIT_WINDOW_MS,
  type OxideOptimisticSessionDeps,
  type OxideResumeDeps,
} from "../../src/oxide/oxideRegistration"
import {
  AccountServiceClient,
  AccountServiceError,
  ReadOnlyClientError,
  isClaimAttemptsExhausted,
  type ReceiptResponse,
  type SponsorResponse,
  type UserOpJson,
} from "../../src/oxide/accountServiceClient"
import {
  ESCALATION_MAX_RETRIES,
  PendingRegistrationStore,
  type PendingRegistrationRecord,
} from "../../src/core/services/registration"
import { composeWireNameHash } from "../../src/core/services/wireDomain"
import { deriveBootstrapKey } from "../../src/oxide/oxideAccountKeys"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../__test-helpers__/resetSingleton"

const OXIDE_ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
const OTHER_ACCOUNT = "0x00000000000000000000000000000000000000bb" as Address
const REGISTRY = "0x0000000000000000000000000000000000000001" as Address
const FACTORY = "0x0000000000000000000000000000000000000002" as Address
const ENTRYPOINT = "0x0000000000000000000000000000000000000003" as Address
const RESOLVER = "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871" as Address
const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex
const SECRET = { toString: () => `0x${"11".repeat(32)}` }
const R1KEY = { qx: `0x${"33".repeat(32)}` as Hex, qy: `0x${"44".repeat(32)}` as Hex }
const OTHER_R1KEY = { qx: `0x${"55".repeat(32)}` as Hex, qy: `0x${"66".repeat(32)}` as Hex }
const USER_OP_HASH = `0x${"ab".repeat(32)}` as Hex
const OTHER_HASH = `0x${"ba".repeat(32)}` as Hex
const DOMAIN_SIG = `0x${"ce".repeat(65)}` as Hex
const ZERO_NAME_HASH = `0x${"00".repeat(32)}` as Hex
const OTHER_NAME_HASH = `0x${"ef".repeat(32)}` as Hex
const CLAIM = { signature: DOMAIN_SIG, nonce: "1", deadline: "999" }
const NAME_HASH = composeWireNameHash("alice", "oxidestaging.eth")
const SPONSORED: SponsorResponse = {
  accountGasLimits: `0x${"06".repeat(32)}`,
  preVerificationGas: "50000",
  gasFees: `0x${"07".repeat(32)}`,
  paymasterAndData: "0xbeef",
  validUntil: "0",
  validAfter: "0",
}

const ENV = {
  registry: REGISTRY,
  factory: FACTORY,
  entryPoint: ENTRYPOINT,
  ensDomain: "oxidestaging.eth",
  resolver: RESOLVER,
  rollupVersion: 3n,
  l1ChainId: 11155111,
}

class FlakyAdapter extends InMemoryStorageAdapter {
  /** Fail every setItem once `writesBeforeFailure` successful writes have happened (-1 = never). */
  writesBeforeFailure = -1
  private writes = 0

  override async setItem(key: string, value: string): Promise<void> {
    if (this.writesBeforeFailure >= 0 && this.writes >= this.writesBeforeFailure) {
      throw new Error("disk full")
    }
    this.writes++
    return super.setItem(key, value)
  }
}

function freshStore(adapter: InMemoryStorageAdapter = new InMemoryStorageAdapter()) {
  resetSingleton(PendingRegistrationStore as unknown as { instance: PendingRegistrationStore | null })
  return PendingRegistrationStore.get(adapter)
}

function makeL1() {
  return {
    predictAccountAddress: vi.fn(async () => OXIDE_ACCOUNT),
    getAccountNonce: vi.fn(async () => 0n),
    readUserAddress: vi.fn(async () => zeroAddress as Address),
    getUser: vi.fn(async () => ({ nameHash: ZERO_NAME_HASH, l2Address: L2_ADDRESS, rollupVersion: 3n })),
    getUserOpHash: vi.fn(async () => USER_OP_HASH),
    getAuthKeys: vi.fn(async () => [{ key: R1KEY, metadata: "0x" as Hex }]),
    getCode: vi.fn(async () => undefined),
  }
}

function makeRoutes() {
  return {
    signDomain: vi.fn(async () => ({ ...CLAIM })),
    sponsor: vi.fn(async () => SPONSORED),
    bundle: vi.fn(async () => ({ userOpHash: USER_OP_HASH })),
    receipt: vi.fn(async (): Promise<ReceiptResponse> => ({ receipt: null })),
  }
}

function makeSession(over: Partial<OxideOptimisticSessionDeps> = {}) {
  const store = freshStore((over as { adapter?: InMemoryStorageAdapter }).adapter)
  const l1 = makeL1()
  const accountService = makeRoutes()
  const attest = { ensureRegisteredKey: vi.fn(async () => "k1") }
  let nowMs = 1_700_000_000_000
  const deps = {
    tag: "alice",
    env: ENV,
    masterSecret: SECRET,
    l2Address: L2_ADDRESS,
    accountService,
    attest,
    r1Key: R1KEY,
    l1,
    pendingStore: store,
    now: () => nowMs,
    ...over,
  } as unknown as OxideOptimisticSessionDeps
  return {
    deps,
    store,
    l1,
    accountService,
    advance: (ms: number) => {
      nowMs += ms
    },
    nowMs: () => nowMs,
  }
}

function makeTick(seed?: Partial<PendingRegistrationRecord>, adapter?: InMemoryStorageAdapter) {
  const store = freshStore(adapter)
  const l1 = makeL1()
  const readClient = {
    receipt: vi.fn(async (): Promise<ReceiptResponse> => ({ receipt: null })),
  }
  const signRoutes = makeRoutes()
  const attest = { ensureRegisteredKey: vi.fn(async () => "k1") }
  const getSignDeps = vi.fn(async () => ({
    masterSecret: SECRET,
    accountService: signRoutes,
    attest,
  }))
  let nowMs = 1_700_000_000_000
  const deps = {
    env: ENV,
    l1,
    readClient,
    pendingStore: store,
    getSignDeps,
    now: () => nowMs,
  } as unknown as OxideResumeDeps
  const seedRecord = async () => {
    if (!seed) return
    await store.upsert(OXIDE_ACCOUNT, {}, {
      tag: "alice",
      nameHash: `0x${"77".repeat(32)}` as Hex,
      l2Address: L2_ADDRESS,
      l1ChainId: ENV.l1ChainId,
      phase: "submitted",
      retries: 0,
      startTime: nowMs,
      ...seed,
    })
  }
  return {
    deps,
    store,
    l1,
    readClient,
    signRoutes,
    getSignDeps,
    seedRecord,
    advance: (ms: number) => {
      nowMs += ms
    },
    nowMs: () => nowMs,
  }
}

beforeEach(() => {
  resetSingleton(PendingRegistrationStore as unknown as { instance: PendingRegistrationStore | null })
})

// ─── Session ────────────────────────────────────────────────────────────────────

describe("startOxideRegistrationSession — outcomes", () => {
  it("reports submitted with the claim only after an accepted POST; the record carries the promoted hash", async () => {
    const { deps, store, accountService, nowMs } = makeSession()
    const result = await startOxideRegistrationSession(deps)

    expect(result).toEqual({
      status: "submitted",
      name: "alice.oxidestaging.eth",
      oxideAccount: OXIDE_ACCOUNT,
      claim: CLAIM,
    })
    expect(accountService.bundle).toHaveBeenCalledOnce()
    const record = store.get(OXIDE_ACCOUNT)!
    expect(record.userOpHash).toBe(USER_OP_HASH)
    expect(record.submittedAt).toBe(nowMs())
    expect(record.attempt).toBeUndefined()
    expect(record.r1Key).toEqual(R1KEY)
    expect(record.l1ChainId).toBe(ENV.l1ChainId)
  })

  it("reports claim → sponsor → bundle through onStage, in order", async () => {
    const { deps } = makeSession()
    const stages: string[] = []
    await startOxideRegistrationSession({ ...deps, onStage: (s) => stages.push(s) })
    expect(stages).toEqual(["claim", "sponsor", "bundle"])
  })

  it("treats a typed duplicate as submitted with the locally-derived hash promoted", async () => {
    const { deps, store, accountService } = makeSession()
    accountService.bundle.mockRejectedValueOnce(
      new AccountServiceError(409, "op already submitted", { reason: "duplicate" }),
    )
    const result = await startOxideRegistrationSession(deps)
    expect(result.status).toBe("submitted")
    expect(store.get(OXIDE_ACCOUNT)?.userOpHash).toBe(USER_OP_HASH)
  })

  it("never promotes an accepted response whose hash differs from the local one", async () => {
    const { deps, store, accountService } = makeSession()
    accountService.bundle.mockResolvedValueOnce({ userOpHash: OTHER_HASH })
    const result = await startOxideRegistrationSession(deps)
    expect(result.status).toBe("pending_ambiguous")
    const record = store.get(OXIDE_ACCOUNT)!
    expect(record.userOpHash).toBeUndefined()
    expect(record.attempt?.userOpHash).toBe(USER_OP_HASH)
  })

  it("keeps a resumable record on a bundle 401 — attempt cleared, needs_credentials", async () => {
    const { deps, store, accountService } = makeSession()
    accountService.bundle.mockRejectedValueOnce(new AccountServiceError(401, "missing credentials"))
    const result = await startOxideRegistrationSession(deps)
    expect(result.status).toBe("needs_credentials")
    const record = store.get(OXIDE_ACCOUNT)!
    expect(record.phase).toBe("submitted")
    expect(record.attempt).toBeUndefined()
    expect(record.userOpHash).toBeUndefined()
  })

  it("clears the dead attempt on a pre-handler limiter 429 and schedules the server's backoff", async () => {
    const { deps, store, accountService, nowMs } = makeSession()
    accountService.bundle.mockRejectedValueOnce(
      new AccountServiceError(429, "Too many onboarding requests", {}, 60),
    )
    const result = await startOxideRegistrationSession(deps)
    expect(result.status).toBe("pending_ambiguous")
    const record = store.get(OXIDE_ACCOUNT)!
    expect(record.attempt).toBeUndefined()
    expect(record.nextAttemptAt).toBe(nowMs() + 60_000)
  })

  it("keeps the attempt bookmark on an ambiguous network failure", async () => {
    const { deps, store, accountService } = makeSession()
    accountService.bundle.mockRejectedValueOnce(new Error("network timeout"))
    const result = await startOxideRegistrationSession(deps)
    expect(result.status).toBe("pending_ambiguous")
    expect(store.get(OXIDE_ACCOUNT)?.attempt?.userOpHash).toBe(USER_OP_HASH)
  })

  it("removes the record before throwing on a definite rejection", async () => {
    const { deps, store, accountService } = makeSession()
    accountService.bundle.mockRejectedValueOnce(
      new AccountServiceError(400, "op not allowlisted"),
    )
    await expect(startOxideRegistrationSession(deps)).rejects.toMatchObject({ status: 400 })
    expect(store.get(OXIDE_ACCOUNT)).toBeNull()
  })

  it("aborts with nothing spent when the claiming stamp cannot persist — no backend call at all", async () => {
    const adapter = new FlakyAdapter()
    adapter.writesBeforeFailure = 0
    const { deps, accountService } = makeSession({ adapter } as never)
    await expect(startOxideRegistrationSession(deps)).rejects.toThrow("disk full")
    expect(accountService.signDomain).not.toHaveBeenCalled()
    expect(accountService.bundle).not.toHaveBeenCalled()
  })

  it("aborts before the POST when the pre-POST attempt stamp fails — the claiming record survives", async () => {
    const adapter = new FlakyAdapter()
    adapter.writesBeforeFailure = 1
    const { deps, accountService } = makeSession({ adapter } as never)
    await expect(startOxideRegistrationSession(deps)).rejects.toThrow("disk full")
    expect(accountService.bundle).not.toHaveBeenCalled()
    // The durable claiming checkpoint remains the resume tick's re-drive target.
    const reloaded = freshStore(adapter)
    await reloaded.load()
    expect(reloaded.get(OXIDE_ACCOUNT)?.phase).toBe("claiming")
  })

  it("still reports submitted when only the post-accept promotion write fails", async () => {
    const adapter = new FlakyAdapter()
    adapter.writesBeforeFailure = 2
    const { deps, accountService } = makeSession({ adapter } as never)
    const result = await startOxideRegistrationSession(deps)
    expect(result.status).toBe("submitted")
    expect(accountService.bundle).toHaveBeenCalledOnce()
    // The DURABLE copy still carries the attempt bookmark: a reload polls the same hash.
    const reloaded = freshStore(adapter)
    await reloaded.load()
    expect(reloaded.get(OXIDE_ACCOUNT)?.attempt?.userOpHash).toBe(USER_OP_HASH)
  })

  it("stamps the claiming record before the first backend call — a crashed claim leaves it behind", async () => {
    const { deps, store, accountService } = makeSession()
    accountService.signDomain.mockRejectedValueOnce(new Error("network down"))
    await expect(startOxideRegistrationSession(deps)).rejects.toThrow("network down")
    const record = store.get(OXIDE_ACCOUNT)!
    expect(record.phase).toBe("claiming")
    expect(record.tag).toBe("alice")
    expect(record.attempt).toBeUndefined()
    expect(record.userOpHash).toBeUndefined()
  })

  it("re-entry into the same live registration preserves custody bookmarks and retry history", async () => {
    const { deps, store, accountService, nowMs } = makeSession()
    const startedAt = nowMs() - 60_000
    await store.upsert(OXIDE_ACCOUNT, {}, {
      tag: "alice",
      nameHash: NAME_HASH,
      l2Address: L2_ADDRESS,
      r1Key: R1KEY,
      l1ChainId: ENV.l1ChainId,
      userOpHash: OTHER_HASH,
      submittedAt: startedAt,
      phase: "submitted",
      retries: 2,
      startTime: startedAt,
    })
    accountService.bundle.mockRejectedValueOnce(new Error("network timeout"))
    const result = await startOxideRegistrationSession(deps)
    expect(result.status).toBe("pending_ambiguous")
    const record = store.get(OXIDE_ACCOUNT)!
    expect(record.userOpHash).toBe(OTHER_HASH) // earlier custody survives the re-entry
    expect(record.retries).toBe(2)
    expect(record.startTime).toBe(startedAt)
    expect(record.attempt?.userOpHash).toBe(USER_OP_HASH)
  })

  it("a different tag overwrites the prior record wholesale — a lost race restarts clean", async () => {
    const { deps, store, nowMs } = makeSession()
    await store.upsert(OXIDE_ACCOUNT, {}, {
      tag: "bob",
      nameHash: OTHER_NAME_HASH,
      l2Address: L2_ADDRESS,
      l1ChainId: ENV.l1ChainId,
      userOpHash: OTHER_HASH,
      phase: "failed_taken",
      retries: 3,
      startTime: nowMs() - 60_000,
    })
    await startOxideRegistrationSession(deps)
    const record = store.get(OXIDE_ACCOUNT)!
    expect(record.tag).toBe("alice")
    expect(record.retries).toBe(0)
    expect(record.userOpHash).toBe(USER_OP_HASH)
  })

  it("removes the claiming record when the sponsor 409 disambiguates to another claimant", async () => {
    const { deps, store, accountService, l1 } = makeSession()
    accountService.sponsor.mockRejectedValueOnce(new AccountServiceError(409, "reserved"))
    l1.readUserAddress
      .mockResolvedValueOnce(zeroAddress as Address) // precheck
      .mockResolvedValue(OTHER_ACCOUNT) // 409 disambiguation
    expect((await startOxideRegistrationSession(deps)).status).toBe("taken")
    expect(store.get(OXIDE_ACCOUNT)).toBeNull()
  })

  it("short-circuits to registered when the name already resolves to our account", async () => {
    const { deps, accountService, l1 } = makeSession()
    l1.readUserAddress.mockResolvedValue(OXIDE_ACCOUNT)
    const result = await startOxideRegistrationSession(deps)
    expect(result.status).toBe("registered")
    expect(accountService.signDomain).not.toHaveBeenCalled()
  })

  it("returns taken when a different account holds the name", async () => {
    const { deps, l1 } = makeSession()
    l1.readUserAddress.mockResolvedValue(OTHER_ACCOUNT)
    expect((await startOxideRegistrationSession(deps)).status).toBe("taken")
  })

  it("surfaces an account that already holds a different name — named only when locally mapped", async () => {
    const mapped = makeSession({
      resolveLocalTag: async () => "older",
    } as Partial<OxideOptimisticSessionDeps>)
    mapped.l1.getUser.mockResolvedValue({ nameHash: OTHER_NAME_HASH, l2Address: L2_ADDRESS, rollupVersion: 3n })
    expect(await startOxideRegistrationSession(mapped.deps)).toEqual({
      status: "already_registered",
      name: "older.oxidestaging.eth",
      nameHash: OTHER_NAME_HASH,
      oxideAccount: OXIDE_ACCOUNT,
    })

    const unmapped = makeSession()
    unmapped.l1.getUser.mockResolvedValue({ nameHash: OTHER_NAME_HASH, l2Address: L2_ADDRESS, rollupVersion: 3n })
    expect((await startOxideRegistrationSession(unmapped.deps)) as unknown).toMatchObject({
      status: "already_registered",
      name: null,
    })
  })

  it("propagates a typed exhaustion refusal from the claim", async () => {
    const { deps, accountService } = makeSession()
    accountService.signDomain.mockRejectedValueOnce(
      new AccountServiceError(429, "too many attempts", { reason: "claim_attempts_exhausted" }),
    )
    const err = await startOxideRegistrationSession(deps).catch((e: unknown) => e)
    expect(isClaimAttemptsExhausted(err)).toBe(true)
  })

  it("does not mistake the sponsorship-quota 429 for the terminal exhaustion refusal", async () => {
    // Both are 429s; only the reason separates a budget that refills from one that is spent.
    expect(
      isClaimAttemptsExhausted(
        new AccountServiceError(429, "sponsorship quota exceeded for this device/user", {
          reason: "sponsorship_quota_exceeded",
        }),
      ),
    ).toBe(false)
  })

  it("treats a sponsorship-quota 429 on the bundle as rate limiting, whatever the reason says", async () => {
    const { deps, accountService, store, nowMs } = makeSession()
    accountService.bundle.mockRejectedValueOnce(
      new AccountServiceError(
        429,
        "sponsorship quota exceeded for this device/user",
        { reason: "sponsorship_quota_exceeded" },
        3_600,
      ),
    )
    const result = await startOxideRegistrationSession(deps)
    expect(result.status).toBe("pending_ambiguous")
    const record = store.get(OXIDE_ACCOUNT)!
    // A pre-handler refusal means the bundler never took the op: drop the dead attempt rather
    // than poll for a receipt that cannot exist, and wait out the server's backoff.
    expect(record.attempt).toBeUndefined()
    expect(record.nextAttemptAt).toBe(nowMs() + 3_600_000)
  })

})

// ─── Resume tick: detection half ────────────────────────────────────────────────

describe("resumeOxideRegistration — detection", () => {
  it("confirms a registered name via detection only — sign-deps never load (no r1 key)", async () => {
    const world = makeTick({ r1Key: undefined })
    await world.seedRecord()
    world.l1.readUserAddress.mockResolvedValue(OXIDE_ACCOUNT)
    expect(await resumeOxideRegistration(world.deps)).toBe("confirmed")
    expect(world.store.get(OXIDE_ACCOUNT)?.phase).toBe("confirmed")
    expect(world.getSignDeps).not.toHaveBeenCalled()
  })

  it("requires the pinned r1 key to match — some other installed key is not enough", async () => {
    const world = makeTick({ r1Key: R1KEY })
    await world.seedRecord()
    world.l1.readUserAddress.mockResolvedValue(OXIDE_ACCOUNT)
    world.l1.getAuthKeys.mockResolvedValue([{ key: OTHER_R1KEY, metadata: "0x" as Hex }])
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.store.get(OXIDE_ACCOUNT)?.phase).toBe("submitted")

    world.l1.getAuthKeys.mockResolvedValue([
      { key: OTHER_R1KEY, metadata: "0x" as Hex },
      { key: R1KEY, metadata: "0x" as Hex },
    ])
    world.advance(RESUME_TRANSIENT_RETRY_MS + 1)
    expect(await resumeOxideRegistration(world.deps)).toBe("confirmed")
  })

  it("an account-service failure never blocks the direct reads — a lost race still closes failed_taken", async () => {
    // Detection decides on the chain, not on the service: the registry read is what closes this
    // record, so a refused account-service call must not short-circuit the tick before it runs.
    const world = makeTick({})
    await world.seedRecord()
    world.readClient.receipt.mockRejectedValue(new AccountServiceError(429, "limited"))
    world.l1.readUserAddress.mockResolvedValue(OTHER_ACCOUNT)
    expect(await resumeOxideRegistration(world.deps)).toBe("taken")
    expect(world.store.get(OXIDE_ACCOUNT)?.phase).toBe("failed_taken")
  })

  it("adopts a different on-chain name only when locally mapped with a matching l2Address", async () => {
    const world = makeTick({})
    await world.seedRecord()
    world.l1.getUser.mockResolvedValue({ nameHash: OTHER_NAME_HASH, l2Address: L2_ADDRESS, rollupVersion: 3n })
    ;(world.deps as { resolveLocalTag?: (h: Hex) => Promise<string | null> }).resolveLocalTag =
      async () => "older"
    expect(await resumeOxideRegistration(world.deps)).toBe("confirmed")
    const record = world.store.get(OXIDE_ACCOUNT)!
    expect(record.tag).toBe("older")
    expect(record.nameHash).toBe(OTHER_NAME_HASH)
  })

  it("routes an unmapped adoption to recovery — no guessed identity", async () => {
    const world = makeTick({})
    await world.seedRecord()
    world.l1.getUser.mockResolvedValue({ nameHash: OTHER_NAME_HASH, l2Address: L2_ADDRESS, rollupVersion: 3n })
    expect(await resumeOxideRegistration(world.deps)).toBe("needs_recovery")
    const record = world.store.get(OXIDE_ACCOUNT)!
    expect(record.nameHash).toBe(OTHER_NAME_HASH)
    expect(record.tag).toBe("alice")
  })

  it("routes a mapped adoption with a mismatched Registry l2Address to recovery", async () => {
    const world = makeTick({})
    await world.seedRecord()
    world.l1.getUser.mockResolvedValue({
      nameHash: OTHER_NAME_HASH,
      l2Address: `0x${"99".repeat(32)}` as Hex,
      rollupVersion: 3n,
    })
    ;(world.deps as { resolveLocalTag?: (h: Hex) => Promise<string | null> }).resolveLocalTag =
      async () => "older"
    expect(await resumeOxideRegistration(world.deps)).toBe("needs_recovery")
  })

  it("stamps a backoff when a detection read throws — a blip must not become a hot retry loop", async () => {
    const world = makeTick({})
    await world.seedRecord()
    world.l1.readUserAddress.mockRejectedValue(new Error("rpc down"))
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.store.get(OXIDE_ACCOUNT)?.nextAttemptAt).toBe(
      world.nowMs() + RESUME_TRANSIENT_RETRY_MS,
    )
  })

  it("stamps a backoff when the re-sign branch's attest call throws", async () => {
    const world = makeTick({})
    await world.seedRecord()
    world.getSignDeps.mockResolvedValue({
      masterSecret: SECRET,
      accountService: world.signRoutes,
      attest: { ensureRegisteredKey: vi.fn(async () => { throw new Error("attest down") }) },
    } as never)
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.store.get(OXIDE_ACCOUNT)?.nextAttemptAt).toBeDefined()
  })

  it("no-ops on a chain mismatch and on an expectedRecord mismatch", async () => {
    const world = makeTick({ l1ChainId: 1 })
    await world.seedRecord()
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.readClient.receipt).not.toHaveBeenCalled()

    const world2 = makeTick({})
    await world2.seedRecord()
    expect(
      await resumeOxideRegistration(world2.deps, {
        expectedRecord: { account: OTHER_ACCOUNT, nameHash: `0x${"77".repeat(32)}` },
      }),
    ).toBe("pending")
    expect(world2.readClient.receipt).not.toHaveBeenCalled()
  })

  it("returns idle with no record", async () => {
    const world = makeTick()
    expect(await resumeOxideRegistration(world.deps)).toBe("idle")
  })
})

// ─── Resume tick: receipt polling + the attempt bookmark ───────────────────────

describe("resumeOxideRegistration — receipt polling", () => {
  it("discovers a lost-but-accepted response via the attempt hash — no re-sign, no budget", async () => {
    const world = makeTick({
      attempt: { userOpHash: USER_OP_HASH, attemptedAt: 1_700_000_000_000 },
    })
    await world.seedRecord()
    world.readClient.receipt.mockResolvedValue({
      receipt: { txHash: `0x${"dd".repeat(32)}` as Hex, success: true },
    })
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    const record = world.store.get(OXIDE_ACCOUNT)!
    expect(record.userOpHash).toBe(USER_OP_HASH)
    expect(record.attempt).toBeUndefined()
    expect(record.receiptConfirmedAt).toBeDefined()
    expect(record.retries).toBe(0)
    expect(world.getSignDeps).not.toHaveBeenCalled()
  })

  it("polls ONLY the attempt hash while one is outstanding — a stale promoted hash never shadows it", async () => {
    const world = makeTick({
      userOpHash: OTHER_HASH,
      submittedAt: 1_699_999_000_000,
      attempt: { userOpHash: USER_OP_HASH, attemptedAt: 1_700_000_000_000 },
    })
    await world.seedRecord()
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.readClient.receipt).toHaveBeenCalledWith({ userOpHash: USER_OP_HASH })
    expect(world.getSignDeps).not.toHaveBeenCalled()
  })

  it("stays detection-only while confirming, even past the submit window", async () => {
    const world = makeTick({
      userOpHash: USER_OP_HASH,
      submittedAt: 1_700_000_000_000 - SUBMIT_WINDOW_MS - 1,
      receiptConfirmedAt: 1_700_000_000_000 - 1,
    })
    await world.seedRecord()
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.getSignDeps).not.toHaveBeenCalled()
  })

  it("escalates once the confirming window lapses; a forced tick clears the marker and re-signs", async () => {
    const world = makeTick({
      userOpHash: USER_OP_HASH,
      submittedAt: 1_700_000_000_000 - CONFIRMING_WINDOW_MS - 60_000,
      receiptConfirmedAt: 1_700_000_000_000 - CONFIRMING_WINDOW_MS - 1,
    })
    await world.seedRecord()
    // Silent tick: escalates visibly, still detection-only.
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.store.get(OXIDE_ACCOUNT)?.retries).toBe(ESCALATION_MAX_RETRIES)
    expect(world.getSignDeps).not.toHaveBeenCalled()
    // Forced tick: clears the marker and re-enters through the re-sign branch.
    world.advance(RESUME_TRANSIENT_RETRY_MS + 1)
    expect(await resumeOxideRegistration(world.deps, { force: true })).toBe("pending")
    expect(world.store.get(OXIDE_ACCOUNT)?.receiptConfirmedAt).toBeUndefined()
    expect(world.signRoutes.signDomain).toHaveBeenCalled()
  })

  it("marks a failed receipt and re-signs on the NEXT tick — no loop on the failed hash", async () => {
    const world = makeTick({
      attempt: { userOpHash: USER_OP_HASH, attemptedAt: 1_700_000_000_000 },
    })
    await world.seedRecord()
    world.readClient.receipt.mockResolvedValue({
      receipt: { txHash: `0x${"dd".repeat(32)}` as Hex, success: false },
    })
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    const record = world.store.get(OXIDE_ACCOUNT)!
    expect(record.receiptFailedHash).toBe(USER_OP_HASH)
    expect(record.attempt).toBeUndefined()
    expect(world.getSignDeps).not.toHaveBeenCalled()

    world.advance(RESUME_TRANSIENT_RETRY_MS + 1)
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.signRoutes.signDomain).toHaveBeenCalledOnce()
    // A fresh accepted cycle clears the failed marker.
    expect(world.store.get(OXIDE_ACCOUNT)?.receiptFailedHash).toBeUndefined()
  })

  it("a receipt failure coinciding with a lost race closes failed_taken without a re-sign", async () => {
    const world = makeTick({
      attempt: { userOpHash: USER_OP_HASH, attemptedAt: 1_700_000_000_000 },
      receiptFailedHash: USER_OP_HASH,
    })
    await world.seedRecord()
    world.l1.readUserAddress.mockResolvedValue(OTHER_ACCOUNT)
    expect(await resumeOxideRegistration(world.deps)).toBe("taken")
    expect(world.signRoutes.signDomain).not.toHaveBeenCalled()
  })

  it("polls without loading sign-deps while the submit window is open", async () => {
    const world = makeTick({
      attempt: { userOpHash: USER_OP_HASH, attemptedAt: 1_700_000_000_000 - 10_000 },
    })
    await world.seedRecord()
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.readClient.receipt).toHaveBeenCalled()
    expect(world.getSignDeps).not.toHaveBeenCalled()
  })
})

// ─── Resume tick: re-sign half ─────────────────────────────────────────────────

describe("resumeOxideRegistration — re-sign", () => {
  it("re-drives a crashed claiming record through the re-sign branch and promotes it to submitted", async () => {
    // The session died between the claiming stamp and the POST — no bookmarks at all. The tick
    // must run the full claim → sponsor → sign → POST pipeline off the record's pins.
    const world = makeTick({ phase: "claiming" })
    await world.seedRecord()
    world.signRoutes.bundle.mockResolvedValue({ userOpHash: USER_OP_HASH })
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    const record = world.store.get(OXIDE_ACCOUNT)!
    expect(record.phase).toBe("submitted")
    expect(record.userOpHash).toBe(USER_OP_HASH)
    expect(record.retries).toBe(1)
    expect(world.signRoutes.signDomain).toHaveBeenCalledOnce()
  })

  it("re-signs past the submit window: arms retries before signDomain, promotes on accept", async () => {
    const world = makeTick({
      userOpHash: OTHER_HASH,
      submittedAt: 1_700_000_000_000 - SUBMIT_WINDOW_MS - 1,
    })
    await world.seedRecord()
    world.signRoutes.bundle.mockResolvedValue({ userOpHash: USER_OP_HASH })
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    const record = world.store.get(OXIDE_ACCOUNT)!
    expect(record.retries).toBe(1)
    expect(record.userOpHash).toBe(USER_OP_HASH)
    expect(record.attempt).toBeUndefined()
    expect(world.signRoutes.signDomain).toHaveBeenCalledOnce()
  })

  it("escalates after three armed cycles: the fourth silent tick is detection-only, force re-signs", async () => {
    const world = makeTick({})
    await world.seedRecord()
    world.signRoutes.bundle.mockRejectedValue(new AccountServiceError(401, "expired session"))
    for (let cycle = 1; cycle <= ESCALATION_MAX_RETRIES; cycle++) {
      expect(await resumeOxideRegistration(world.deps)).toBe("pending")
      expect(world.store.get(OXIDE_ACCOUNT)?.retries).toBe(cycle)
      world.advance(RESUME_TRANSIENT_RETRY_MS + 1)
    }
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.signRoutes.signDomain).toHaveBeenCalledTimes(ESCALATION_MAX_RETRIES)

    world.advance(RESUME_TRANSIENT_RETRY_MS + 1)
    await resumeOxideRegistration(world.deps, { force: true })
    expect(world.signRoutes.signDomain).toHaveBeenCalledTimes(ESCALATION_MAX_RETRIES + 1)
  })

  it("blocked ticks consume nothing — repeated locked-wallet ticks never escalate", async () => {
    const world = makeTick({})
    await world.seedRecord()
    world.getSignDeps.mockResolvedValue(null as never)
    for (let i = 0; i < 5; i++) {
      expect(await resumeOxideRegistration(world.deps)).toBe("pending")
      world.advance(RESUME_TRANSIENT_RETRY_MS + 1)
    }
    expect(world.store.get(OXIDE_ACCOUNT)?.retries).toBe(0)
    expect(world.signRoutes.signDomain).not.toHaveBeenCalled()
  })

  it("defers when the unlocked secret derives a different account — zero budget consumed", async () => {
    const world = makeTick({})
    await world.seedRecord()
    world.l1.predictAccountAddress.mockResolvedValue(OTHER_ACCOUNT)
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.store.get(OXIDE_ACCOUNT)?.retries).toBe(0)
    expect(world.signRoutes.signDomain).not.toHaveBeenCalled()
  })

  it("closes failed_terminal only on the typed exhaustion reason; other 429s back off via Retry-After", async () => {
    const world = makeTick({})
    await world.seedRecord()
    world.signRoutes.signDomain.mockRejectedValueOnce(
      new AccountServiceError(429, "rate limited", {}, 45),
    )
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    const afterRateLimit = world.store.get(OXIDE_ACCOUNT)!
    expect(afterRateLimit.phase).toBe("submitted")
    expect(afterRateLimit.nextAttemptAt).toBe(world.nowMs() + 45_000)

    world.advance(46_000)
    world.signRoutes.signDomain.mockRejectedValueOnce(
      new AccountServiceError(429, "too many attempts", { reason: "claim_attempts_exhausted" }),
    )
    expect(await resumeOxideRegistration(world.deps)).toBe("failed")
    expect(world.store.get(OXIDE_ACCOUNT)?.phase).toBe("failed_terminal")
  })

  it("honors an hours-scale sponsorship-quota Retry-After without treating it as terminal", async () => {
    // The server's per-subject quota refuses with a 429 whose Retry-After can be a whole
    // window. The record must simply wait that long — it is not the exhaustion reason, and a
    // quota that refills must never look like a dead registration.
    const world = makeTick({})
    await world.seedRecord()
    world.signRoutes.sponsor.mockRejectedValueOnce(
      new AccountServiceError(
        429,
        "sponsorship quota exceeded for this device/user",
        { reason: "sponsorship_quota_exceeded" },
        86_400,
      ),
    )

    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    const record = world.store.get(OXIDE_ACCOUNT)!
    expect(record.phase).not.toBe("failed_terminal")
    expect(record.nextAttemptAt).toBe(world.nowMs() + 86_400_000)
  })

  it("waits out an inflight 503 the same way, so a racing duplicate never fails the record", async () => {
    const world = makeTick({})
    await world.seedRecord()
    world.signRoutes.sponsor.mockRejectedValueOnce(
      new AccountServiceError(
        503,
        "a sponsorship attempt for this op is already in flight",
        { reason: "sponsorship_inflight" },
        5,
      ),
    )

    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.store.get(OXIDE_ACCOUNT)?.phase).not.toBe("failed_terminal")
  })

  it("re-sign duplicate promotes; 401 clears the dead attempt so sign-in can re-sign immediately", async () => {
    const dup = makeTick({})
    await dup.seedRecord()
    dup.signRoutes.bundle.mockRejectedValueOnce(
      new AccountServiceError(409, "op already submitted", { reason: "duplicate" }),
    )
    expect(await resumeOxideRegistration(dup.deps)).toBe("pending")
    expect(dup.store.get(OXIDE_ACCOUNT)?.userOpHash).toBe(USER_OP_HASH)

    const cred = makeTick({})
    await cred.seedRecord()
    cred.signRoutes.bundle.mockRejectedValue(new AccountServiceError(401, "expired session"))
    expect(await resumeOxideRegistration(cred.deps)).toBe("pending")
    const record = cred.store.get(OXIDE_ACCOUNT)!
    expect(record.attempt).toBeUndefined()
    expect(record.userOpHash).toBeUndefined()
    // Post-sign-in forced tick re-signs immediately — no submit-window wait on a dead hash.
    cred.signRoutes.bundle.mockResolvedValue({ userOpHash: USER_OP_HASH })
    await resumeOxideRegistration(cred.deps, { force: true })
    expect(cred.store.get(OXIDE_ACCOUNT)?.userOpHash).toBe(USER_OP_HASH)
  })

  it("closes failed_taken when the sponsor 409 disambiguates to another claimant", async () => {
    const world = makeTick({})
    await world.seedRecord()
    world.signRoutes.sponsor.mockRejectedValueOnce(new AccountServiceError(409, "reserved"))
    world.l1.readUserAddress
      .mockResolvedValueOnce(zeroAddress as Address) // detection read
      .mockResolvedValue(OTHER_ACCOUNT) // 409 disambiguation
    expect(await resumeOxideRegistration(world.deps)).toBe("taken")
  })

  it("rebuilds from the record's pins under an account switch — r1 key and l2Address from the record", async () => {
    const world = makeTick({ r1Key: OTHER_R1KEY, l2Address: `0x${"ee".repeat(32)}` as Hex })
    await world.seedRecord()
    world.signRoutes.bundle.mockResolvedValue({ userOpHash: USER_OP_HASH })
    await resumeOxideRegistration(world.deps)
    // The sponsored op was built from record pins, not from any ambient active-account source:
    // its callData embeds the record's l2Address (hex substring check keeps this black-box).
    const sponsoredOp = (world.signRoutes.sponsor.mock.calls[0][0] as { userOp: { callData: string } })
      .userOp
    expect(sponsoredOp.callData).toContain("ee".repeat(32))
    expect(sponsoredOp.callData).toContain(OTHER_R1KEY.qx.slice(2))
  })

  it("aborts the cycle when the pre-POST attempt stamp cannot persist", async () => {
    const adapter = new FlakyAdapter()
    const world = makeTick({}, adapter)
    await world.seedRecord()
    // Allow the retries-arm write, then fail the attempt stamp.
    adapter.writesBeforeFailure = 2
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.signRoutes.bundle).not.toHaveBeenCalled()
  })

  it("forced ticks bypass backoff but still serialize behind the tail", async () => {
    const world = makeTick({ nextAttemptAt: 1_700_000_000_000 + 60_000 })
    await world.seedRecord()
    expect(await resumeOxideRegistration(world.deps)).toBe("pending")
    expect(world.l1.readUserAddress).not.toHaveBeenCalled()

    // The registry read is the tick's first I/O, so it doubles as the ordering probe.
    const order: string[] = []
    world.l1.readUserAddress.mockImplementation(async () => {
      order.push("tick")
      return zeroAddress as Address
    })
    const first = resumeOxideRegistration(world.deps, { force: true })
    const second = resumeOxideRegistration(world.deps, { force: true }).then((r) => {
      order.push("second-done")
      return r
    })
    await Promise.all([first, second])
    expect(order[0]).toBe("tick")
    expect(order).toContain("second-done")
  })
})

// ─── Build pins: the fixture, and the semantics behind it ──────────────────────

/**
 * The exact `sponsor` and `bundle` request bodies both build routes produce for this suite's
 * inputs: tag "alice", ENV, SECRET, R1KEY, L2_ADDRESS, nonce 0, undeployed account. Every
 * signature involved is deterministic — secp256k1 over a fixed message, RFC-6979 nonces, low-S —
 * so the payloads are byte-stable across runs and machines.
 *
 * Regenerating legitimately: change an input, run this file, copy the received values in, run
 * again to confirm they are stable. A diff nobody changed an input for is exactly the build drift
 * these pin, and must be explained before it is accepted.
 */
const FIXTURE_INIT_CODE =
  "0x00000000000000000000000000000000000000024c96a38900000000000000000000000095748f83352cc888ce9a1f61b59a79c0a7add8cb"
const FIXTURE_CALL_DATA =
  "0xe9ae5c5301000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000058000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000003000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000002c000000000000000000000000000000000000000000000000000000000000003e000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000001c4a5177083362ff52ec1322af82c3743567f194601ce6513a0f846f8851a1334e3bdd706cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd000000000000000000000000000000000000000000000000000000000000000384e44ad61a0d03fc7d2502f89895bdb6a01c164d8dacf0ba34a2890104fb969310027da18a3d21cba583d58e88a1fa5c7e2a11ff4cfb9f7cbdc42ab4aa6bcdb2000000000000000000000000f902df6c3d057230ac8c2fbd7a86ad03aff2f87100000000000000000000000000000000000000000000000000000000000000e0000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000003e700000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000041cecececececececececececececececececececececececececececececececececececececececececececececececececececececececececececececececece000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000aa0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000845e1cc65033333333333333333333333333333333333333333333333333333333333333334444444444444444444444444444444444444444444444444444444444444444000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000aa0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000c47f23690ca2684cf36ba4706c4ba1942d74b2fc793bfe7e67efe35bbf7651f96ada8afe26000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000560143b9b4e5fbadae5869bddda335daa448186b12bb00890355a2f3c825e2ac97548864e8873b2df34319131ec0044f25bf279c178d1690b708a7557244f2cb009e96d739dce8b52e0cfc8d82ff65d24851651ef3051c0000000000000000000000000000000000000000000000000000000000000000000000000000"
const FIXTURE_K1_SIGNATURE =
  "0xbce891b6536f8ceba21c4af13ae12b62182f94b3ba35f15384096ea1d97b48ae745b26a66ac6116f3e6656ca722c197c5e7f3d544bc57cad49693c0abb546d751b"

const FIXTURE_SPONSOR_REQUEST = {
  keyId: "k1",
  userOp: {
    sender: OXIDE_ACCOUNT,
    nonce: "0",
    initCode: FIXTURE_INIT_CODE,
    callData: FIXTURE_CALL_DATA,
    accountGasLimits: "0x000000000000000000000000000493e00000000000000000000000000007a120",
    preVerificationGas: "200000",
    gasFees: "0x0000000000000000000000003b9aca0000000000000000000000000077359400",
    paymasterAndData: "0x",
    signature: DUMMY_K1_SIGNATURE,
  },
}

/** The same op under the server's gas + paymaster, k1-signed: `adoptSponsorship` in fixture form. */
const FIXTURE_BUNDLE_REQUEST = {
  keyId: "k1",
  userOpHash: USER_OP_HASH,
  userOp: {
    ...FIXTURE_SPONSOR_REQUEST.userOp,
    accountGasLimits: SPONSORED.accountGasLimits,
    preVerificationGas: SPONSORED.preVerificationGas,
    gasFees: SPONSORED.gasFees,
    paymasterAndData: SPONSORED.paymasterAndData,
    signature: FIXTURE_K1_SIGNATURE,
  },
}

/** Both ABIs: a batch call targets either the Registry or the account itself. */
const BATCH_ABI = [...AccountRegistryAbi, ...OxideAccountAbi] as Abi

type BatchCall = { target: Address; value: bigint; data: Hex }

function requestedOp(call: unknown): UserOpJson {
  return (call as { userOp: UserOpJson }).userOp
}

function decodeBatch(callData: Hex): readonly BatchCall[] {
  const [, executionData] = decodeFunctionData({ abi: OxideAccountAbi, data: callData }).args as [
    Hex,
    Hex,
  ]
  const [calls] = decodeAbiParameters(
    parseAbiParameters("(address target,uint256 value,bytes data)[]"),
    executionData,
  ) as [readonly BatchCall[]]
  return calls
}

/** `<function>@<target>` per batch call — the batch's structure, independent of its payloads. */
function batchShape(callData: Hex): string[] {
  return decodeBatch(callData).map((call) => {
    const { functionName } = decodeFunctionData({ abi: BATCH_ABI, data: call.data })
    return `${functionName}@${call.target.toLowerCase()}`
  })
}

/** A record pinned to the session's inputs, aged past the submit window so the tick re-signs. */
function makeResignWorld() {
  return makeTick({
    nameHash: NAME_HASH,
    r1Key: R1KEY,
    userOpHash: OTHER_HASH,
    submittedAt: 1_700_000_000_000 - SUBMIT_WINDOW_MS - 1,
  })
}

describe("signup op build — fixture pin", () => {
  it("the session build produces the pinned sponsor and bundle payloads", async () => {
    const { deps, accountService } = makeSession()
    await startOxideRegistrationSession(deps)

    expect(accountService.sponsor.mock.calls[0][0]).toEqual(FIXTURE_SPONSOR_REQUEST)
    expect(accountService.bundle.mock.calls[0][0]).toEqual(FIXTURE_BUNDLE_REQUEST)
  })

  it("a resume re-sign reproduces the same payloads from the record's pins", async () => {
    // The re-sign rebuilds without `prefetched` and sources l2Address/r1Key from the record, so
    // this pins the arm the session build cannot cover.
    const world = makeResignWorld()
    await world.seedRecord()
    await resumeOxideRegistration(world.deps)

    expect(world.signRoutes.sponsor.mock.calls[0][0]).toEqual(FIXTURE_SPONSOR_REQUEST)
    expect(world.signRoutes.bundle.mock.calls[0][0]).toEqual(FIXTURE_BUNDLE_REQUEST)
  })
})

describe("signup op build — semantics", () => {
  it("batches userSignup, the addAuthKey self-call, then the XMTP setData, and nothing else", async () => {
    const { deps, accountService } = makeSession()
    await startOxideRegistrationSession(deps)

    const callData = requestedOp(accountService.sponsor.mock.calls[0][0]).callData as Hex
    expect(batchShape(callData)).toEqual([
      `userSignup@${REGISTRY}`,
      `addAuthKey@${OXIDE_ACCOUNT}`,
      `setData@${OXIDE_ACCOUNT}`,
    ])

    const calls = decodeBatch(callData)
    const [key, value] = decodeFunctionData({ abi: OxideAccountAbi, data: calls[2].data }).args as [
      Hex,
      Hex,
    ]
    expect(key.toLowerCase()).toBe(XMTP_KV_KEY.toLowerCase())
    // The published binding recovers to the address the app's own XMTP client derives, for THIS
    // account on THIS chain.
    const verified = await verifyXmtpBinding(value, {
      account: OXIDE_ACCOUNT,
      chainId: ENV.l1ChainId,
    })
    expect(verified?.xmtpAddress).toBe(deriveXmtpSigner(SECRET.toString() as Hex).address)
  })

  it("drops addAuthKey without an r1 key — a two-call batch", async () => {
    const { deps, accountService } = makeSession({
      r1Key: undefined,
    } as Partial<OxideOptimisticSessionDeps>)
    await startOxideRegistrationSession(deps)

    const callData = requestedOp(accountService.sponsor.mock.calls[0][0]).callData as Hex
    expect(batchShape(callData)).toEqual([`userSignup@${REGISTRY}`, `setData@${OXIDE_ACCOUNT}`])
  })

  it("signs up with the supplied resolver, rollupVersion and l2Address", async () => {
    const { deps, accountService } = makeSession()
    await startOxideRegistrationSession(deps)

    const callData = requestedOp(accountService.sponsor.mock.calls[0][0]).callData as Hex
    const [user] = decodeFunctionData({
      abi: AccountRegistryAbi,
      data: decodeBatch(callData)[0].data,
    }).args as [UserArg]
    expect(user.nameHash).toBe(NAME_HASH)
    expect(user.l2Address).toBe(L2_ADDRESS)
    expect(user.rollupVersion).toBe(ENV.rollupVersion)
    expect(user.resolver.toLowerCase()).toBe(RESOLVER.toLowerCase())
  })

  it("carries factory initCode only while the account is undeployed", async () => {
    const fresh = makeSession()
    await startOxideRegistrationSession(fresh.deps)
    expect(requestedOp(fresh.accountService.sponsor.mock.calls[0][0]).initCode).toBe(
      encodeAccountInitCode(FACTORY, deriveBootstrapKey(SECRET).address as Address),
    )

    const deployed = makeSession()
    deployed.l1.getCode.mockReset().mockResolvedValue("0x6001")
    await startOxideRegistrationSession(deployed.deps)
    expect(requestedOp(deployed.accountService.sponsor.mock.calls[0][0]).initCode).toBe("0x")
  })

  it("raises the batch callGasLimit to the onboarding limit", async () => {
    const { deps, accountService } = makeSession()
    await startOxideRegistrationSession(deps)

    const op = requestedOp(accountService.sponsor.mock.calls[0][0])
    // accountGasLimits packs [verificationGasLimit(16) ‖ callGasLimit(16)].
    expect(BigInt(slice(op.accountGasLimits as Hex, 16, 32))).toBe(500_000n)
  })

  it("adopts ONLY the sponsored fields — sender, nonce, initCode and callData stay ours", async () => {
    const { deps, accountService } = makeSession()
    await startOxideRegistrationSession(deps)

    const local = requestedOp(accountService.sponsor.mock.calls[0][0])
    const bundled = requestedOp(accountService.bundle.mock.calls[0][0])
    expect({
      sender: bundled.sender,
      nonce: bundled.nonce,
      initCode: bundled.initCode,
      callData: bundled.callData,
    }).toEqual({
      sender: local.sender,
      nonce: local.nonce,
      initCode: local.initCode,
      callData: local.callData,
    })
    expect(bundled.accountGasLimits).toBe(SPONSORED.accountGasLimits)
    expect(bundled.preVerificationGas).toBe(SPONSORED.preVerificationGas)
    expect(bundled.gasFees).toBe(SPONSORED.gasFees)
    expect(bundled.paymasterAndData).toBe(SPONSORED.paymasterAndData)
  })

  it("the re-sign build keeps the same batch structure", async () => {
    const world = makeResignWorld()
    await world.seedRecord()
    await resumeOxideRegistration(world.deps)

    const callData = requestedOp(world.signRoutes.sponsor.mock.calls[0][0]).callData as Hex
    expect(batchShape(callData)).toEqual([
      `userSignup@${REGISTRY}`,
      `addAuthKey@${OXIDE_ACCOUNT}`,
      `setData@${OXIDE_ACCOUNT}`,
    ])
  })
})

// ─── Read-only client + contract pins ──────────────────────────────────────────

describe("read-only client construction", () => {
  it("constructs without a credential provider and permits open routes", () => {
    const client = new AccountServiceClient("http://localhost:1", { readOnly: true })
    expect(client).toBeInstanceOf(AccountServiceClient)
  })

  it("throws typed on a gated call — even under testMode", async () => {
    const client = new AccountServiceClient("http://localhost:1", {
      readOnly: true,
      testMode: true,
    })
    await expect(
      client.signDomain({ keyId: "k", nameHash: ZERO_NAME_HASH, userAddress: OXIDE_ACCOUNT }),
    ).rejects.toBeInstanceOf(ReadOnlyClientError)
  })

  it("actually reaches the open route — detection is credential-free end to end", async () => {
    // The load-bearing half of R10: a refactor routing receipt through the gate would otherwise
    // still pass the construction-only assertions above.
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ receipt: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    )
    vi.stubGlobal("fetch", fetchMock)
    try {
      const client = new AccountServiceClient("http://localhost:1", { readOnly: true })
      await client.receipt({ userOpHash: USER_OP_HASH })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      // No credential headers on the call.
      for (const [, init] of fetchMock.mock.calls as unknown as [string, RequestInit][]) {
        const headers = (init?.headers ?? {}) as Record<string, string>
        expect(headers["x-app-attest-assertion"]).toBeUndefined()
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe("wire-contract pins", () => {
  it("SponsorResponse and ReceiptResponse keep their exact shapes", () => {
    // A rebase that re-types the wire must break here, loudly.
    const sponsor: SponsorResponse = {
      accountGasLimits: "0x00",
      preVerificationGas: "0",
      gasFees: "0x00",
      paymasterAndData: "0x",
      validUntil: "0",
      validAfter: "0",
    }
    expect(Object.keys(sponsor).sort()).toEqual([
      "accountGasLimits",
      "gasFees",
      "paymasterAndData",
      "preVerificationGas",
      "validAfter",
      "validUntil",
    ])
    const receipt: ReceiptResponse = { receipt: { txHash: "0x00", success: true } }
    expect(Object.keys(receipt)).toEqual(["receipt"])
  })
})
