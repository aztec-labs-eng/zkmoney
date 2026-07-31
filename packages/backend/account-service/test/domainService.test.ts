import { afterEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"

import { DomainService } from "../src/services/domain/domain_service.js"
import type { DomainConfig } from "../src/services/domain/config.js"
import type { OperatorSigner } from "../src/signers/OperatorSigner.js"
import type { PgClaimStore, ReserveResult } from "../src/stores/PgClaimStore.js"
import { HttpError } from "../src/httpError.js"
import { createApp } from "../app.js"
import type { AccountServiceConfig } from "../src/config.js"

const CONFIG: DomainConfig = {
  registry: `0x${"11".repeat(20)}` as Address,
  chainId: 31337n,
  validityWindowSeconds: 3600,
  reservationLeaseSeconds: 120,
  maxClaimAttempts: 5,
}

const NAME_HASH = `0x${"ab".repeat(32)}` as Hex
const USER = `0x${"22".repeat(20)}` as Address
const SIG = `0x${"cc".repeat(65)}` as Hex

function makeService(nowSeconds?: () => Promise<number>, reserveResult?: ReserveResult) {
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
  const signer = { signTypedData: vi.fn(async () => SIG), address: USER } as unknown as OperatorSigner
  const service = new DomainService(CONFIG, signer, claims, nowSeconds)
  return { service, reserve }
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
    // A chain clock warped hours ahead of wall time (the sandbox case that broke the sponsor cap).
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

describe("HttpError — extended constructor compatibility", () => {
  it("2-arg call sites behave unchanged", () => {
    const err = new HttpError(400, "bad")
    expect(err.status).toBe(400)
    expect(err.options).toEqual({})
  })
})

describe("createApp — domain-only clock wiring", () => {
  function domainOnlyConfig(over: Partial<AccountServiceConfig> = {}): AccountServiceConfig {
    return {
      port: 0,
      enabledServices: ["domain"],
      IS_TEST_MODE: true,
      freeze: false,
      chainId: 31337n,
      registry: `0x${"11".repeat(20)}` as Address,
      domainOwnerPrivateKey: `0x${"77".repeat(32)}`,
      domainValidityWindowSeconds: 3600,
      reservationLeaseSeconds: 120,
      maxClaimAttempts: 5,
      paymasterValidityWindowSeconds: 3600,
      paymasterVerificationGasLimit: 100000n,
      paymasterPostOpGasLimit: 50000n,
      acceptedCredentials: ["app-attest"],
      ...over,
    } as AccountServiceConfig
  }

  it("wires chainNow from a configured L1 RPC without running the P-256 preflight", async () => {
    // The RPC is unreachable, so a boot that dialed it (the a1 preflight) would fail;
    // resolving proves the preflight stayed paymaster/bundler-gated. viem clients dial
    // lazily, so building the clock client is boot-safe.
    const { domainService, shutdown } = await createApp(
      domainOnlyConfig({ l1RpcUrl: "http://127.0.0.1:1" }),
    )
    try {
      expect(domainService).not.toBeNull()
      expect(
        (domainService as unknown as { chainNow?: () => Promise<number> }).chainNow,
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
    } finally {
      await shutdown()
    }
  })
})
