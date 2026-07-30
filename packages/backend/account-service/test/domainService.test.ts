import { describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"

import { DomainService } from "../src/services/domain/domain_service.js"
import type { DomainConfig } from "../src/services/domain/config.js"
import type { OperatorSigner } from "../src/signers/OperatorSigner.js"
import type { PgClaimStore, ReserveResult } from "../src/stores/PgClaimStore.js"

const CONFIG: DomainConfig = {
  registry: `0x${"11".repeat(20)}` as Address,
  chainId: 31337n,
  validityWindowSeconds: 21_600,
  reservationLeaseSeconds: 120,
  maxClaimAttempts: 5,
  refreshThresholdSeconds: 14_400 + 1800,
}

const NAME_HASH = `0x${"ab".repeat(32)}` as Hex
const USER = `0x${"22".repeat(20)}` as Address
const SIG = `0x${"cc".repeat(65)}` as Hex

function makeService(nowSeconds?: () => Promise<number>) {
  // reserve() returns 'reserved' so signName reaches the sign+finalize path; the deadline it
  // computes from nowSeconds() is captured off the reserve params.
  const reserve = vi.fn(async (p: { deadline?: bigint; nowSeconds: number; validityWindowSeconds: number }) => {
    return {
      kind: "reserved" as const,
      nonce: 7n,
      deadline: BigInt(p.nowSeconds + p.validityWindowSeconds),
    } satisfies ReserveResult
  })
  const finalize = vi.fn(async () => ({ kind: "finalized" as const }))
  const claims = { reserve, finalize } as unknown as PgClaimStore
  const signer = { signTypedData: vi.fn(async () => SIG), address: USER } as unknown as OperatorSigner
  const service = new DomainService(CONFIG, signer, claims, nowSeconds)
  return { service, reserve }
}

describe("DomainService — deadline clock", () => {
  it("defaults to wall-clock time when no chain clock is injected (a2 standalone)", async () => {
    const before = Math.floor(Date.now() / 1000)
    const { service, reserve } = makeService()
    const out = await service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    const now = reserve.mock.calls[0][0].nowSeconds
    expect(now).toBeGreaterThanOrEqual(before)
    expect(out.deadline).toBe(String(now + CONFIG.validityWindowSeconds))
  })

  it("sources the deadline from the injected chain clock (a1 gasless), not wall time", async () => {
    // A chain clock warped hours ahead of wall time (the sandbox case that broke the sponsor cap).
    const chainNow = Math.floor(Date.now() / 1000) + 10_000
    const { service, reserve } = makeService(async () => chainNow)
    const out = await service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER })
    expect(reserve.mock.calls[0][0].nowSeconds).toBe(chainNow)
    expect(out.deadline).toBe(String(chainNow + CONFIG.validityWindowSeconds))
  })

  it("refuses with a retryable 503 when the chain clock is unreadable, rather than signing off wall time", async () => {
    const { service, reserve } = makeService(async () => {
      throw new Error("rpc down")
    })
    await expect(
      service.signName({ keyId: "d", nameHash: NAME_HASH, userAddress: USER }),
    ).rejects.toMatchObject({ status: 503, options: { retryAfterSec: 15 } })
    // No attempt consumed: the ledger is never reached, so a retry starts from a clean slate.
    expect(reserve).not.toHaveBeenCalled()
  })
})
