import { afterEach, describe, expect, it, vi } from "vitest"
import express from "express"
import { createHash } from "node:crypto"
import type { AddressInfo } from "node:net"
import type { Address, Hex } from "viem"
import { predictAccountAddressLocally, REGISTRATION_SWEEP_FEE } from "@oxide/l1-contracts"

import { DomainService } from "../../src/services/domain/domain_service.js"
import type { PgGoldenTicketStore, RedeemedTicket } from "../../src/stores/PgGoldenTicketStore.js"
import { composeWireNameHash } from "../../src/db/seed/wireNameHash.js"
import { DRAWN_TAG_SHAPE } from "../../src/services/domain/drawnNames.js"
import { NameRegisteredError, TicketBoundError } from "../../src/stores/PgNamePolicyStore.js"
import type { DomainConfig } from "../../src/services/domain/config.js"
import type { OperatorSigner } from "../../src/signers/OperatorSigner.js"
import type { PgClaimStore, ReserveResult } from "../../src/stores/PgClaimStore.js"
import type {
  AvailabilityResult,
  GrantKind,
  PgNamePolicyStore,
  ReservationOutcome,
  TermsGrant,
} from "../../src/stores/PgNamePolicyStore.js"
import { HttpError } from "../../src/httpError.js"
import { createApp } from "../../app.js"
import { domainOnlyConfig } from "../harness/config.js"

const TERMS_CONTRACT = `0x${"33".repeat(20)}` as Address

const CONFIG: DomainConfig = {
  registry: `0x${"11".repeat(20)}` as Address,
  chainId: 31337n,
  validityWindowSeconds: 3600,
  reservationLeaseSeconds: 120,
  reservationHoldSeconds: 604_800,
  maxClaimAttempts: 5,
  registrationFee: 2n * REGISTRATION_SWEEP_FEE,
  registrationMin: 10_000n,
  registrationSweepFee: REGISTRATION_SWEEP_FEE,
  earnedFee: REGISTRATION_SWEEP_FEE,
  earnedMin: 10_000n,
  ticketFee: REGISTRATION_SWEEP_FEE,
  ticketMin: 0n,
  earnedTagMax: 0,
}

/** CONFIG with terms signing on: the terms contract set and the earned-tag cap open. */
const TERMS_CONFIG: DomainConfig = {
  ...CONFIG,
  registrationController: TERMS_CONTRACT,
  earnedTagMax: 500,
}

const FACTORY = `0x${"22".repeat(20)}` as Address
const BOOTSTRAP = "0xABebE3ce3c1382633b13f0EE11e3E07CbA852C58" as Address
const PREDICTED = "0x723d5b12Ed8E61334199BFa29d0CC2B0BCfcd921" as Address

/** TERMS_CONFIG with a registrable reduced schedule and the factory the owner check predicts with. */
const REDUCED_CONFIG: DomainConfig = {
  ...TERMS_CONFIG,
  accountFactory: FACTORY,
  registrationSweepFee: 500n,
  earnedFee: 500n,
  earnedMin: 10_000n,
  ticketFee: 500n,
  ticketMin: 0n,
}

const NAME_HASH = `0x${"ab".repeat(32)}` as Hex
const USER = `0x${"22".repeat(20)}` as Address
const SIG = `0x${"cc".repeat(65)}` as Hex

function makeService(
  nowSeconds?: () => Promise<number>,
  reserveResult?: ReserveResult,
  opts?: {
    checkAndReserve?: ReservationOutcome
    checkAvailability?: AvailabilityResult | (() => Promise<AvailabilityResult>)
    getOrCreateTerms?: TermsGrant | (() => Promise<TermsGrant>)
    /** What presenting a grant token binds as; undefined refuses it. */
    grantKind?: GrantKind
    /** Whether this key already spent a drawn grant on the name. */
    spentDrawn?: boolean
    entitlement?: string
    tickets?: RedeemedTicket[] | (() => Promise<RedeemedTicket[]>)
    config?: DomainConfig
    termsConsumed?: (nonce: bigint) => Promise<boolean>
    nameRegistered?: (nameHash: Hex) => Promise<boolean>
    mintDrawnGrant?: () => Promise<boolean>
  },
) {
  // reserve() returns 'reserved' so signName reaches the sign+finalize path; the deadline it
  // computes from nowSeconds() is captured off the reserve params.
  const reserve = vi.fn(
    async (p: { nowSeconds: number; validityWindowSeconds: number }): Promise<ReserveResult> => {
      return (
        reserveResult ?? {
          kind: "reserved" as const,
          nonce: 7n,
          deadline: BigInt(p.nowSeconds + p.validityWindowSeconds),
        }
      )
    },
  )
  const finalize = vi.fn(async () => ({ kind: "finalized" as const }))
  const claims = { reserve, finalize } as unknown as PgClaimStore
  const checkAndReserve = vi.fn(
    async (_name: Hex, _key: string, deadline: bigint): Promise<ReservationOutcome> =>
      opts?.checkAndReserve ?? { kind: "ok", deadline },
  )
  const getOrCreateTerms = vi.fn(async (): Promise<TermsGrant> => {
    const terms = opts?.getOrCreateTerms
    if (typeof terms === "function") return terms()
    return (
      terms ?? { nonce: 999n, fee: CONFIG.registrationFee, minDeposit: 10_000n, reduced: false }
    )
  })
  const entitlementFor = vi.fn(async () => opts?.entitlement)
  const checkAvailability = vi.fn(async (): Promise<AvailabilityResult> => {
    const availability = opts?.checkAvailability
    if (typeof availability === "function") return availability()
    return availability ?? { status: "available", blocked: false }
  })
  const markIssued = vi.fn(async () => {})
  const claimNameGrant = vi.fn(async () => opts?.grantKind)
  const drawnGrantSpentBy = vi.fn(async () => opts?.spentDrawn ?? false)
  const mintDrawnGrant = vi.fn(async () => (await opts?.mintDrawnGrant?.()) ?? true)
  const policy = {
    checkAndReserve,
    checkAvailability,
    getOrCreateTerms,
    entitlementFor,
    markIssued,
    claimNameGrant,
    drawnGrantSpentBy,
    mintDrawnGrant,
  } as unknown as PgNamePolicyStore
  const signer = {
    signTypedData: vi.fn(async () => SIG),
    address: USER,
  } as unknown as OperatorSigner
  const ticketsFor = vi.fn(async (): Promise<RedeemedTicket[]> => {
    const tickets = opts?.tickets
    if (typeof tickets === "function") return tickets()
    return tickets ?? []
  })
  const tickets = { ticketsFor } as unknown as PgGoldenTicketStore
  const service = new DomainService(
    opts?.config ?? CONFIG,
    signer,
    claims,
    policy,
    nowSeconds,
    tickets,
    opts?.termsConsumed,
    opts && "nameRegistered" in opts ? opts.nameRegistered : async () => false,
  )
  return {
    service,
    reserve,
    checkAndReserve,
    checkAvailability,
    getOrCreateTerms,
    ticketsFor,
    markIssued,
    claimNameGrant,
    mintDrawnGrant,
    signer,
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe("DomainService — deadline clock", () => {
  it("defaults to wall-clock time when no chain clock is injected (no L1 RPC configured)", async () => {
    const before = Math.floor(Date.now() / 1000)
    const { service, reserve } = makeService()
    const out = await service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    const now = reserve.mock.calls[0][0].nowSeconds
    expect(now).toBeGreaterThanOrEqual(before)
    expect(out.deadline).toBe(String(now + CONFIG.validityWindowSeconds))
  })

  it("sources the deadline from the injected chain clock, not wall time", async () => {
    // A chain clock warped hours ahead of wall time (the sandbox case wall-clock deadlines fail).
    const chainNow = Math.floor(Date.now() / 1000) + 10_000
    const { service, reserve } = makeService(async () => chainNow)
    const out = await service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    expect(reserve.mock.calls[0][0].nowSeconds).toBe(chainNow)
    expect(out.deadline).toBe(String(chainNow + CONFIG.validityWindowSeconds))
  })

  it("refuses with a retryable 503 when the chain clock is unreadable and no last-good read exists", async () => {
    const { service, reserve } = makeService(async () => {
      throw new Error("rpc down")
    })
    await expect(
      service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER }),
    ).rejects.toMatchObject({ status: 503, options: { retryAfterSec: 15 } })
    // No attempt consumed: the ledger is never reached, so a retry starts from a clean slate.
    expect(reserve).not.toHaveBeenCalled()
  })

  it("bridges an RPC blip with the last-good chain read, projected on the wall clock", async () => {
    vi.useFakeTimers()
    const chainNow = 1_700_000_000
    let healthy = true
    const { service, reserve } = makeService(async () => {
      if (!healthy) throw new Error("rpc down")
      return chainNow
    })

    await service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    expect(reserve.mock.calls[0][0].nowSeconds).toBe(chainNow)

    healthy = false
    vi.advanceTimersByTime(30_000)
    await service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    expect(reserve.mock.calls[1][0].nowSeconds).toBe(chainNow + 30)
  })

  it("refuses once the last-good chain read ages past the staleness window", async () => {
    vi.useFakeTimers()
    let healthy = true
    const { service, reserve } = makeService(async () => {
      if (!healthy) throw new Error("rpc down")
      return 1_700_000_000
    })

    await service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    healthy = false
    vi.advanceTimersByTime(61_000)
    await expect(
      service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER }),
    ).rejects.toMatchObject({ status: 503, options: { retryAfterSec: 15 } })
    expect(reserve).toHaveBeenCalledTimes(1)
  })
})

describe("DomainService — attempts exhaustion", () => {
  it("carries the machine-readable reason the client's terminal-fail gate requires", async () => {
    const { service } = makeService(undefined, { kind: "exhausted" })
    await expect(
      service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER }),
    ).rejects.toMatchObject({
      status: 429,
      options: { details: { reason: "claim_attempts_exhausted" } },
    })
  })
})

describe("DomainService — predicted account, the subject a campaign reservation binds", () => {
  const FACTORY = `0x${"22".repeat(20)}` as Address
  const BOOTSTRAP = "0xABebE3ce3c1382633b13f0EE11e3E07CbA852C58" as Address
  const PREDICTED = "0x723d5b12Ed8E61334199BFa29d0CC2B0BCfcd921"

  it("predicts with oxide's own helper; the vector is pinned in launch-campaign-web/tests/campaignAccount.test.ts", () => {
    const { service } = makeService(undefined, undefined, {
      config: { ...CONFIG, accountFactory: FACTORY },
    })
    expect(service.predictAccount(BOOTSTRAP)).toBe(PREDICTED)
    expect(service.predictAccount(BOOTSTRAP)).toBe(predictAccountAddressLocally(FACTORY, BOOTSTRAP))
  })

  it("refuses with a 503 when the manifest carries no account factory", () => {
    const { service } = makeService()
    let caught: unknown
    try {
      service.predictAccount(BOOTSTRAP)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(HttpError)
    expect(caught).toMatchObject({ status: 503 })
  })
})

describe("DomainService — typed 409 reasons", () => {
  it("distinguishes conflict / inflight on the wire — all wait-and-retry, never 'taken'", async () => {
    const conflicted = makeService(undefined, { kind: "conflict" })
    await expect(
      conflicted.service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER }),
    ).rejects.toMatchObject({ status: 409, options: { details: { reason: "claim_conflict" } } })

    const inflight = makeService(undefined, { kind: "inflight" })
    await expect(
      inflight.service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER }),
    ).rejects.toMatchObject({ status: 409, options: { details: { reason: "claim_inflight" } } })
  })

  it("marks a superseded finalize with its own reason", async () => {
    const { service } = makeService()
    ;(
      (service as unknown as { claims: { finalize: ReturnType<typeof vi.fn> } }).claims
        .finalize as ReturnType<typeof vi.fn>
    ).mockResolvedValue({ kind: "superseded" })
    await expect(
      service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER }),
    ).rejects.toMatchObject({ status: 409, options: { details: { reason: "claim_superseded" } } })
  })
})

describe("DomainService — issued stamp on the hold", () => {
  it("stamps the hold once the claim is in hand, on a fresh sign and on a replay alike", async () => {
    const fresh = makeService()
    await fresh.service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    expect(fresh.markIssued).toHaveBeenCalledWith(NAME_HASH, "d")

    const replay = makeService(undefined, {
      kind: "issued",
      nonce: 7n,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
      signature: SIG,
    })
    await replay.service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    expect(replay.markIssued).toHaveBeenCalledWith(NAME_HASH, "d")
  })

  it("stamps nothing when the claim is refused", async () => {
    const { service, markIssued } = makeService(undefined, { kind: "inflight" })
    await expect(
      service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER }),
    ).rejects.toMatchObject({ status: 409 })
    expect(markIssued).not.toHaveBeenCalled()
  })

  it("answers 503 when the stamp cannot be written, so the client replays", async () => {
    const { service, markIssued } = makeService()
    markIssued.mockRejectedValueOnce(new Error("db down"))
    await expect(
      service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER }),
    ).rejects.toMatchObject({ status: 503 })
  })
})

describe("DomainService — name policy gate (blocklist + global reservation)", () => {
  it("refuses a blocked name before touching the claim ledger", async () => {
    const { service, reserve } = makeService(undefined, undefined, {
      checkAndReserve: { kind: "blocked" },
    })
    await expect(
      service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER }),
    ).rejects.toMatchObject({ status: 403, options: { details: { reason: "name_blocked" } } })
    expect(reserve).not.toHaveBeenCalled()
  })

  it("refuses a name reserved by another subject before touching the claim ledger", async () => {
    const { service, reserve } = makeService(undefined, undefined, {
      checkAndReserve: { kind: "held-by-other" },
    })
    await expect(
      service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER }),
    ).rejects.toMatchObject({ status: 409, options: { details: { reason: "name_reserved" } } })
    expect(reserve).not.toHaveBeenCalled()
  })

  it("reserves with this keyId and the 7-day hold deadline, and reports the hold", async () => {
    const { service, checkAndReserve } = makeService()
    const before = Math.floor(Date.now() / 1000)
    const out = await service.signName({
      keyId: "device-1",
      nameHash: NAME_HASH,
      userAddress: USER,
    })
    expect(checkAndReserve).toHaveBeenCalledOnce()
    const [nameHash, keyId, deadline, nowSeconds] = checkAndReserve.mock.calls[0]
    expect(nameHash).toBe(NAME_HASH)
    expect(keyId).toBe("device-1")
    expect(nowSeconds).toBeGreaterThanOrEqual(before)
    // The reservation deadline is the HOLD (7-day cap), not the claim's short validity window.
    expect(deadline).toBe(BigInt(nowSeconds + CONFIG.reservationHoldSeconds))
    expect(out.hold).toEqual({ deadline: deadline.toString() })
  })

  it("reports the store's anchored hold, not the one this re-sign asked for", async () => {
    const anchored = 1_790_000_000n
    const { service } = makeService(undefined, undefined, {
      checkAndReserve: { kind: "ok", deadline: anchored },
    })
    const out = await service.signName({
      keyId: "device-1",
      nameHash: NAME_HASH,
      userAddress: USER,
    })
    expect(out.hold).toEqual({ deadline: anchored.toString() })
  })

  it("503s on a name-policy store failure rather than proceeding", async () => {
    const { service, reserve } = makeService()
    ;(
      service as unknown as { policy: { checkAndReserve: ReturnType<typeof vi.fn> } }
    ).policy.checkAndReserve = vi.fn(async () => {
      throw new Error("connection reset")
    })
    await expect(
      service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER }),
    ).rejects.toMatchObject({ status: 503 })
    expect(reserve).not.toHaveBeenCalled()
  })
})

describe("DomainService — on-chain registration gate", () => {
  const registered = { status: 409, options: { details: { reason: "name_registered" } } }
  const unavailable = { status: 503, options: { retryAfterSec: 15 } }
  it.each([
    ["a registered name", async (nameHash: Hex) => nameHash === NAME_HASH, registered],
    ["any name when the read fails", () => Promise.reject(new Error("rpc down")), unavailable],
    ["any name without a registry reader", undefined, unavailable],
  ])("refuses %s before any store call or signature", async (_, nameRegistered, refusal) => {
    const { service, signer, ...store } = makeService(undefined, undefined, {
      nameRegistered,
      config: TERMS_CONFIG,
    })
    const input = { keyId: "d", nameHash: NAME_HASH, userAddress: USER, grantToken: "t" }
    await expect(service.signName(input)).rejects.toMatchObject(refusal)
    for (const spy of [...Object.values(store), signer.signTypedData]) {
      expect(spy).not.toHaveBeenCalled()
    }
  })
})

describe("DomainService — availability probe (unauthenticated, read-only)", () => {
  it("reports available / reserved / blocked, issuing nothing", async () => {
    for (const status of ["available", "reserved", "blocked"] as const) {
      const result = { status, blocked: status === "blocked" }
      const { service, reserve, checkAvailability } = makeService(undefined, undefined, {
        checkAvailability: result,
      })
      await expect(service.checkAvailability(NAME_HASH)).resolves.toEqual(result)
      expect(checkAvailability).toHaveBeenCalledOnce()
      // A probe reserves nothing: the per-device claim ledger is never touched.
      expect(reserve).not.toHaveBeenCalled()
    }
  })

  it("judges reservation liveness against the injected chain clock", async () => {
    const chainNow = Math.floor(Date.now() / 1000) + 10_000
    const { service, checkAvailability } = makeService(async () => chainNow, undefined, {
      checkAvailability: { status: "reserved", blocked: false },
    })
    await service.checkAvailability(NAME_HASH)
    expect(checkAvailability).toHaveBeenCalledWith(NAME_HASH, chainNow, undefined, undefined)
  })

  it("maps a name-policy store failure to a retryable 503", async () => {
    const { service } = makeService()
    ;(
      service as unknown as { policy: { checkAvailability: ReturnType<typeof vi.fn> } }
    ).policy.checkAvailability = vi.fn(async () => {
      throw new Error("connection reset")
    })
    await expect(service.checkAvailability(NAME_HASH)).rejects.toMatchObject({ status: 503 })
  })

  it("reports a name registered on chain as reserved, even after its DB hold lapsed", async () => {
    const nameRegistered = vi.fn(async () => true)
    const { service } = makeService(undefined, undefined, {
      checkAvailability: { status: "available", blocked: false },
      nameRegistered,
    })
    await expect(service.checkAvailability(NAME_HASH)).resolves.toEqual({
      status: "reserved",
      blocked: false,
    })
    expect(nameRegistered).toHaveBeenCalledWith(NAME_HASH)
  })

  it.each(["reserved", "blocked"] as const)(
    "skips the Registry when the DB already reports %s",
    async (status) => {
      const nameRegistered = vi.fn(async () => true)
      const result = { status, blocked: status === "blocked" }
      const { service } = makeService(undefined, undefined, {
        checkAvailability: result,
        nameRegistered,
      })
      await expect(service.checkAvailability(NAME_HASH)).resolves.toEqual(result)
      expect(nameRegistered).not.toHaveBeenCalled()
    },
  )

  it("answers from the DB alone without a Registry reader", async () => {
    const { service } = makeService(undefined, undefined, {
      checkAvailability: { status: "available", blocked: false },
      nameRegistered: undefined,
    })
    await expect(service.checkAvailability(NAME_HASH)).resolves.toEqual({
      status: "available",
      blocked: false,
    })
  })

  it("maps an unreadable Registry to a retryable 503", async () => {
    const { service } = makeService(undefined, undefined, {
      nameRegistered: () => Promise.reject(new Error("rpc down")),
    })
    await expect(service.checkAvailability(NAME_HASH)).rejects.toMatchObject({
      status: 503,
      options: { retryAfterSec: 15 },
    })
  })
})

describe("DomainService — signed registration terms", () => {
  it("carries no terms when no terms contract is configured", async () => {
    const { service, getOrCreateTerms } = makeService()
    const out = await service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    expect(out.terms).toBeUndefined()
    // Never even asked: an unset registrationController short-circuits before the store is touched.
    expect(getOrCreateTerms).not.toHaveBeenCalled()
  })

  it("attaches signed terms carrying the store's persisted schedule, nonce and which schedule it is", async () => {
    const { service } = makeService(undefined, undefined, {
      getOrCreateTerms: {
        nonce: 999n,
        fee: REGISTRATION_SWEEP_FEE,
        minDeposit: 10_000n,
        reduced: true,
      },
      config: TERMS_CONFIG,
    })
    const out = await service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    expect(out.terms).toBeDefined()
    expect(out.terms?.signature).toBe(SIG)
    // Amounts and nonce come from the durable grant, passed straight through for the caller to
    // submit on-chain — not re-derived from config at sign time.
    expect(out.terms?.fee).toBe(String(REGISTRATION_SWEEP_FEE))
    expect(out.terms?.minDeposit).toBe("10000")
    expect(out.terms?.nonce).toBe("999")
    // The wallet reads "free tag" off this flag, never off the fee: a reduced fee is still the
    // relayer's cut, not zero.
    expect(out.terms?.reduced).toBe(true)
    // The terms ride the SAME deadline as the NameClaim they accompany.
    expect(out.terms?.deadline).toBe(out.deadline)
  })

  it("quotes the standard schedule once the reduced cap is spent, still signed", async () => {
    const { service } = makeService(undefined, undefined, {
      getOrCreateTerms: {
        nonce: 7n,
        fee: CONFIG.registrationFee,
        minDeposit: 10_000n,
        reduced: false,
      },
      config: TERMS_CONFIG,
    })
    const out = await service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    expect(out.signature).toBe(SIG)
    expect(out.terms?.fee).toBe(String(CONFIG.registrationFee))
    expect(out.terms?.minDeposit).toBe("10000")
    expect(out.terms?.reduced).toBe(false)
  })

  it("passes both schedules and the cap to the store, which decides", async () => {
    const { service, getOrCreateTerms } = makeService(undefined, undefined, {
      config: TERMS_CONFIG,
    })
    await service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    expect(getOrCreateTerms).toHaveBeenCalledWith(
      NAME_HASH,
      expect.any(BigInt),
      { fee: TERMS_CONFIG.registrationFee, minDeposit: TERMS_CONFIG.registrationMin },
      { fee: TERMS_CONFIG.earnedFee, minDeposit: TERMS_CONFIG.earnedMin },
      TERMS_CONFIG.earnedTagMax,
      false,
      {
        deadline: expect.any(BigInt),
        nowSeconds: expect.any(Number),
        keyId: "d",
        ticket: undefined,
        termsConsumed: undefined,
      },
      false,
    )
  })

  it("says which schedule it quoted", async () => {
    const reduced = makeService(undefined, undefined, {
      getOrCreateTerms: { nonce: 1n, fee: 500n, minDeposit: 0n, reduced: true, ticket: true },
      config: REDUCED_CONFIG,
      entitlement: "paylink",
    })
    const out = await reduced.service.signName({
      keyId: "d",
      nameHash: NAME_HASH,
      userAddress: PREDICTED,
      credentialSubject: BOOTSTRAP,
    })
    expect(out.terms?.reduced).toBe(true)
    expect(out.terms?.ticket).toBe(true)

    const standard = makeService(undefined, undefined, { config: TERMS_CONFIG })
    const paid = await standard.service.signName({
      keyId: "d",
      nameHash: NAME_HASH,
      userAddress: USER,
    })
    expect(paid.terms?.reduced).toBe(false)
    expect(paid.terms?.ticket).toBe(false)
  })

  it.each([
    { fee: REGISTRATION_SWEEP_FEE - 1n, minDeposit: 10_000n },
    { fee: REGISTRATION_SWEEP_FEE, minDeposit: 0n },
  ])("never signs an invalid persisted earned schedule: %o", async (schedule) => {
    const { service } = makeService(undefined, undefined, {
      config: TERMS_CONFIG,
      getOrCreateTerms: { nonce: 999n, reduced: true, ...schedule },
    })
    const out = await service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    expect(out.signature).toBe(SIG)
    expect(out.terms).toBeUndefined()
  })

  it("degrades to no terms, without failing the claim, when the terms store errors", async () => {
    const { service } = makeService(undefined, undefined, { config: TERMS_CONFIG })
    ;(
      service as unknown as { policy: { getOrCreateTerms: ReturnType<typeof vi.fn> } }
    ).policy.getOrCreateTerms = vi.fn(async () => {
      throw new Error("connection reset")
    })
    vi.spyOn(console, "error").mockImplementation(() => {})
    const out = await service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    expect(out.signature).toBe(SIG)
    expect(out.terms).toBeUndefined()
    vi.restoreAllMocks()
  })
})

describe("DomainService — drawn names", () => {
  const DRAWN_TERMS: TermsGrant = {
    nonce: 1n,
    fee: 500n,
    minDeposit: 10_000n,
    reduced: true,
    drawn: true,
  }
  const signDrawn = (service: DomainService) =>
    service.signName({
      keyId: "d",
      nameHash: NAME_HASH,
      userAddress: USER,
      credentialSubject: BOOTSTRAP,
      grantToken: "tok",
    })

  it("prices a drawn name reduced for any owner, binding no ticket", async () => {
    const { service, getOrCreateTerms, ticketsFor } = makeService(undefined, undefined, {
      config: REDUCED_CONFIG,
      grantKind: "drawn",
      getOrCreateTerms: DRAWN_TERMS,
    })
    expect((await signDrawn(service)).terms?.reduced).toBe(true)
    expect(ticketsFor).not.toHaveBeenCalled()
    expect(getOrCreateTerms).toHaveBeenCalledWith(
      NAME_HASH,
      expect.any(BigInt),
      expect.anything(),
      { fee: 500n, minDeposit: 10_000n },
      500,
      false,
      expect.anything(),
      true,
    )
  })

  it("spends no entitlement on a drawn name", async () => {
    const { service, getOrCreateTerms } = makeService(undefined, undefined, {
      config: REDUCED_CONFIG,
      grantKind: "drawn",
      entitlement: "zkmoney",
      getOrCreateTerms: DRAWN_TERMS,
    })
    await signDrawn(service)
    expect(getOrCreateTerms).toHaveBeenCalledWith(
      ...Array<unknown>(5).fill(expect.anything()),
      false,
      expect.anything(),
      true,
    )
  })

  it("keeps the drawn price, and the blocklist, when the drawer signs again without the token", async () => {
    const { service, getOrCreateTerms, checkAndReserve } = makeService(undefined, undefined, {
      config: REDUCED_CONFIG,
      spentDrawn: true,
      getOrCreateTerms: DRAWN_TERMS,
    })
    const signed = await service.signName({
      keyId: "d",
      nameHash: NAME_HASH,
      userAddress: USER,
      credentialSubject: BOOTSTRAP,
    })
    expect(signed.terms?.reduced).toBe(true)
    expect(checkAndReserve.mock.calls[0]?.[4]).toBe(false)
    expect(getOrCreateTerms.mock.calls[0]?.[7]).toBe(true)
  })

  it("prices an operator grant standard and waives the blocklist", async () => {
    const { service, getOrCreateTerms, checkAndReserve } = makeService(undefined, undefined, {
      config: REDUCED_CONFIG,
      grantKind: "operator",
    })
    expect((await signDrawn(service)).terms?.reduced).toBe(false)
    expect(checkAndReserve.mock.calls[0]?.[4]).toBe(true)
    expect(getOrCreateTerms).toHaveBeenCalledWith(
      ...Array<unknown>(5).fill(expect.anything()),
      false,
      expect.anything(),
      false,
    )
  })

  it("refuses a drawn sign when no registration controller can take its terms", async () => {
    const { service } = makeService(undefined, undefined, {
      config: { ...REDUCED_CONFIG, registrationController: undefined },
      grantKind: "drawn",
    })
    await expect(signDrawn(service)).rejects.toMatchObject({ status: 503 })
  })

  it("refuses a drawn sign whose terms cannot be issued", async () => {
    const { service } = makeService(undefined, undefined, {
      config: REDUCED_CONFIG,
      grantKind: "drawn",
      getOrCreateTerms: async () => {
        throw new Error("terms store down")
      },
    })
    await expect(signDrawn(service)).rejects.toMatchObject({
      status: 503,
      options: { retryAfterSec: 15 },
    })
  })

  it("draws a free name under the caller's domain, skipping one someone holds", async () => {
    let probes = 0
    const { service, mintDrawnGrant } = makeService(undefined, undefined, {
      checkAvailability: async () =>
        probes++ === 0
          ? { status: "reserved", blocked: false }
          : { status: "available", blocked: false },
    })
    const drawn = await service.drawName("zk.money")
    expect(drawn.tag).toMatch(DRAWN_TAG_SHAPE)
    expect(drawn.nameHash).toBe(composeWireNameHash(drawn.tag, "zk.money"))
    expect(probes).toBe(2)
    expect(mintDrawnGrant).toHaveBeenCalledTimes(1)
    const [tokenHash, nameHash, expiresAt] = mintDrawnGrant.mock.calls[0] as unknown as [
      Buffer,
      Hex,
      Date,
    ]
    expect(nameHash).toBe(drawn.nameHash)
    expect(tokenHash).toEqual(createHash("sha256").update(drawn.grantToken, "utf8").digest())
    expect(drawn.expiresAt).toBe(Math.floor(expiresAt.getTime() / 1000))
    expect(Math.abs(drawn.expiresAt - Date.now() / 1000 - 86_400)).toBeLessThan(60)
  })

  it("skips a drawn name that is already registered on-chain", async () => {
    let reads = 0
    const { service, mintDrawnGrant } = makeService(undefined, undefined, {
      nameRegistered: async () => reads++ === 0,
    })
    const drawn = await service.drawName("zk.money")
    expect(reads).toBe(2)
    expect(mintDrawnGrant).toHaveBeenCalledTimes(1)
    expect(mintDrawnGrant.mock.calls[0]?.[1]).toBe(drawn.nameHash)
  })

  it("draws again when another draw minted the name first", async () => {
    let mints = 0
    const { service, mintDrawnGrant } = makeService(undefined, undefined, {
      mintDrawnGrant: async () => mints++ > 0,
    })
    const drawn = await service.drawName("zk.money")
    expect(mintDrawnGrant).toHaveBeenCalledTimes(2)
    expect(mintDrawnGrant.mock.calls[1]?.[1]).toBe(drawn.nameHash)
    const tokenHash = createHash("sha256").update(drawn.grantToken, "utf8").digest()
    expect(mintDrawnGrant.mock.calls[1]?.[0]).toEqual(tokenHash)
  })

  it("gives up with a retryable 503 when every mint loses", async () => {
    const { service, mintDrawnGrant } = makeService(undefined, undefined, {
      mintDrawnGrant: async () => false,
    })
    await expect(service.drawName("zk.money")).rejects.toMatchObject({
      status: 503,
      options: { retryAfterSec: 15 },
    })
    expect(mintDrawnGrant).toHaveBeenCalledTimes(8)
  })

  it("refuses to draw without a registry reader", async () => {
    const { service, mintDrawnGrant } = makeService(undefined, undefined, {
      nameRegistered: undefined,
    })
    await expect(service.drawName("zk.money")).rejects.toMatchObject({
      status: 503,
      options: { retryAfterSec: 15 },
    })
    expect(mintDrawnGrant).not.toHaveBeenCalled()
  })

  it("mints nothing when the registry cannot be read", async () => {
    const { service, mintDrawnGrant } = makeService(undefined, undefined, {
      nameRegistered: async () => {
        throw new Error("rpc down")
      },
    })
    await expect(service.drawName("zk.money")).rejects.toMatchObject({
      status: 503,
      options: { retryAfterSec: 15 },
    })
    expect(mintDrawnGrant).not.toHaveBeenCalled()
  })

  it("refuses a draw under a domain other than the pinned one", async () => {
    const { service, mintDrawnGrant } = makeService(undefined, undefined, {
      config: { ...CONFIG, ensDomain: "zk.money" },
    })
    for (const domain of ["other.eth", "ZK.money"]) {
      await expect(service.drawName(domain)).rejects.toMatchObject({
        status: 403,
        options: { details: { reason: "domain_mismatch" } },
      })
    }
    expect(mintDrawnGrant).not.toHaveBeenCalled()
  })

  it("gives up with a retryable 503 after 8 held names", async () => {
    const { service, checkAvailability } = makeService(undefined, undefined, {
      checkAvailability: { status: "reserved", blocked: false },
    })
    await expect(service.drawName("zk.money")).rejects.toMatchObject({
      status: 503,
      options: { retryAfterSec: 15 },
    })
    expect(checkAvailability).toHaveBeenCalledTimes(8)
  })
})

describe("/domain/sign — the two 429 classes are distinguishable on the wire", () => {
  it("the route limiter's 429 carries NO reason, so it can never terminal-fail a registration", async () => {
    // The client closes a record failed_terminal only on reason: claim_attempts_exhausted. If the
    // limiter's body ever grew a reason field, a shared-IP user could be permanently failed.
    const service = {
      registry: `0x${"11".repeat(20)}`,
      chainId: 31337n,
      domainOwner: `0x${"22".repeat(20)}`,
      domainOwnerPubKey: `0x${"33".repeat(64)}`,
      signName: vi.fn(async () => ({ signature: SIG, nonce: "1", deadline: "2" })),
    } as unknown as import("../../src/services/domain/domain_service.js").DomainService
    const { createDomainRouter } = await import("../../src/services/domain/router.js")
    const { liveLimiters, resetLimiterCounters } = await import("../harness/limiters.js")
    const { ONBOARDING_GATED_MAX } = await import("../../src/gating/rateLimiting.js")
    const { createPool } = await import("../../src/db/pool.js")

    const pool = createPool()
    await resetLimiterCounters(pool)

    const app = express()
    app.use(express.json())
    app.use(
      "/domain",
      createDomainRouter(service, { testMode: false, verifiers: [] }, liveLimiters(pool)),
    )

    const server = app.listen(0)
    await new Promise((r) => server.once("listening", r))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      // A distinct name per attempt: the budget is charged per name, so a repeat would ride free.
      let limited: Response | undefined
      for (let i = 0; i < ONBOARDING_GATED_MAX + 1 && !limited; i++) {
        const res = await fetch(`${base}/domain/sign`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            keyId: "d",
            nameHash: `0x${i.toString(16).padStart(64, "0")}`,
            userAddress: USER,
          }),
        })
        if (res.status === 429) limited = res
      }
      expect(limited).toBeDefined()
      expect(await limited!.json()).not.toHaveProperty("reason")
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      // The budget is exhausted on purpose; counters are shared storage, so leave it clean.
      await resetLimiterCounters(pool)
      await pool.end()
    }
  })
})

describe("HttpError — extended constructor compatibility", () => {
  it("2-arg call sites behave unchanged", () => {
    const err = new HttpError(400, "bad")
    expect(err.status).toBe(400)
    expect(err.options).toEqual({})
  })
})

describe("createApp — domain-only clock wiring", () => {
  it("wires chainNow from a configured L1 RPC without dialing it at boot", async () => {
    // The RPC is unreachable; resolving proves viem clients dial lazily, so building the clock
    // client is boot-safe even against a dead endpoint.
    const { domainService, shutdown } = await createApp(
      domainOnlyConfig({ l1RpcUrl: "http://127.0.0.1:1" }),
    )
    try {
      expect(domainService).not.toBeNull()
      expect(
        (domainService as unknown as { chainNow?: () => Promise<number> }).chainNow,
      ).toBeDefined()
      expect(
        (domainService as unknown as { nameRegistered?: unknown }).nameRegistered,
      ).toBeDefined()
    } finally {
      await shutdown()
    }
  })

  it("leaves the wall clock in place when no L1 RPC is configured", async () => {
    const { domainService, shutdown } = await createApp(domainOnlyConfig())
    try {
      expect(
        (domainService as unknown as { chainNow?: () => Promise<number> }).chainNow,
      ).toBeUndefined()
      expect(
        (domainService as unknown as { nameRegistered?: unknown }).nameRegistered,
      ).toBeUndefined()
    } finally {
      await shutdown()
    }
  })
})

describe("DomainService — the reduced path", () => {
  const TICKET = `0x${"aa".repeat(32)}` as Hex
  const TICKET_2 = `0x${"bb".repeat(32)}` as Hex
  const reducedGrant: TermsGrant = {
    nonce: 1n,
    fee: 500n,
    minDeposit: 0n,
    reduced: true,
    ticket: true,
  }
  const entitled = (over: Parameters<typeof makeService>[2] = {}) =>
    makeService(undefined, undefined, {
      getOrCreateTerms: reducedGrant,
      config: REDUCED_CONFIG,
      entitlement: "paylink",
      ...over,
    })
  const signAsSubject = (service: DomainService, over: Partial<{ userAddress: Address }> = {}) =>
    service.signName({
      keyId: "d",
      nameHash: NAME_HASH,
      userAddress: PREDICTED,
      credentialSubject: BOOTSTRAP,
      ...over,
    })

  it("refuses a userAddress that is not the subject's own account, before the claim ledger", async () => {
    const { service, reserve, getOrCreateTerms } = entitled()
    await expect(signAsSubject(service, { userAddress: USER })).rejects.toMatchObject({
      status: 403,
      options: { details: { reason: "owner_subject_mismatch" } },
    })
    expect(reserve).not.toHaveBeenCalled()
    expect(getOrCreateTerms).not.toHaveBeenCalled()
  })

  it("leaves the paid path alone: an unentitled subject may name any owner", async () => {
    const { service } = makeService(undefined, undefined, { config: REDUCED_CONFIG })
    const out = await service.signName({
      keyId: "d",
      nameHash: NAME_HASH,
      userAddress: USER,
      credentialSubject: BOOTSTRAP,
    })
    expect(out.terms?.reduced).toBe(false)
  })

  it("refuses a ticket fee of 0 or below the sweep floor without persisting a row", async () => {
    const ticket: RedeemedTicket = {
      nullifier: TICKET,
      userAddress: null,
      boundNameHash: null,
      boundDeadline: null,
    }
    for (const ticketFee of [0n, 499n]) {
      const { service, reserve, getOrCreateTerms } = entitled({
        config: { ...REDUCED_CONFIG, ticketFee },
        tickets: [ticket],
      })
      await expect(signAsSubject(service)).rejects.toMatchObject({
        status: 503,
        options: { details: { reason: "reduced_schedule_invalid" } },
      })
      expect(reserve).not.toHaveBeenCalled()
      expect(getOrCreateTerms).not.toHaveBeenCalled()
    }
  })

  it("refuses a sticky reduced row that cannot register, rather than signing or re-pricing it", async () => {
    const { service, signer } = entitled({
      getOrCreateTerms: { nonce: 1n, fee: 0n, minDeposit: 0n, reduced: true, ticket: true },
    })
    await expect(signAsSubject(service)).rejects.toMatchObject({
      status: 503,
      options: { details: { reason: "reduced_schedule_invalid" } },
    })
    // The NameClaim was signed; the terms were not.
    expect(signer.signTypedData).toHaveBeenCalledTimes(1)
  })

  it("spends the ticket bound to this name first, then an unbound one, then one bound elsewhere", async () => {
    const other = `0x${"cd".repeat(32)}` as Hex
    const ticket = (nullifier: Hex, boundNameHash: Hex | null): RedeemedTicket => ({
      nullifier,
      userAddress: null,
      boundNameHash,
      boundDeadline: null,
    })
    const cases: Array<[RedeemedTicket[], Hex | undefined]> = [
      [[ticket(TICKET, other), ticket(TICKET_2, NAME_HASH)], TICKET_2],
      [[ticket(TICKET, other), ticket(TICKET_2, null)], TICKET_2],
      [[ticket(TICKET, other)], TICKET],
      [[], undefined],
    ]
    for (const [tickets, expected] of cases) {
      const { service, getOrCreateTerms } = entitled({ tickets })
      await signAsSubject(service)
      const context = getOrCreateTerms.mock.calls[0][6] as {
        ticket?: { nullifier: Hex; userAddress: Address }
      }
      expect(context.ticket?.nullifier).toBe(expected)
      if (expected) expect(context.ticket?.userAddress).toBe(PREDICTED)
    }
  })

  it("maps a ticket bound to a live grant elsewhere to a 409 naming that name", async () => {
    const other = `0x${"cd".repeat(32)}` as Hex
    const { service } = entitled({
      getOrCreateTerms: async () => {
        throw new TicketBoundError(TICKET, other)
      },
    })
    await expect(signAsSubject(service)).rejects.toMatchObject({
      status: 409,
      options: { details: { reason: "ticket_bound", boundNameHash: other } },
    })
  })

  it("hands the store the controller's nonce read", async () => {
    const termsConsumed = async () => true
    const ticket: RedeemedTicket = {
      nullifier: TICKET,
      userAddress: null,
      boundNameHash: null,
      boundDeadline: null,
    }
    const { service, getOrCreateTerms } = entitled({ tickets: [ticket], termsConsumed })
    await signAsSubject(service)
    const context = getOrCreateTerms.mock.calls[0][6] as { termsConsumed?: unknown }
    expect(context.termsConsumed).toBe(termsConsumed)
  })

  it("maps a registered name to its own 409 reason", async () => {
    const { service } = entitled({
      getOrCreateTerms: async () => {
        throw new NameRegisteredError(NAME_HASH)
      },
    })
    await expect(signAsSubject(service)).rejects.toMatchObject({
      status: 409,
      options: { details: { reason: "name_registered" } },
    })
  })

  it("refuses the reduced sign when the ticket store is unreadable", async () => {
    const { service, reserve } = entitled({
      tickets: async () => {
        throw new Error("connection reset")
      },
    })
    await expect(signAsSubject(service)).rejects.toMatchObject({ status: 503 })
    expect(reserve).not.toHaveBeenCalled()
  })

  it("skips the schedule and owner checks when terms issuance is off", async () => {
    const { service, getOrCreateTerms } = entitled({
      config: { ...REDUCED_CONFIG, registrationController: undefined, earnedFee: 0n },
    })
    const out = await signAsSubject(service)
    expect(out.terms).toBeUndefined()
    expect(getOrCreateTerms).not.toHaveBeenCalled()
  })
})
