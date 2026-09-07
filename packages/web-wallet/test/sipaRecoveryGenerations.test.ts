/**
 * Recovery reconstructs an undeployed deposit across EVERY generation on the rollup, not just the
 * pinned one. A roll keeps the rollup version and deploys a new pool, and the pool is one of the
 * immutable words the SIPA address commits to — so a deposit taken before the roll is only
 * reproducible against the retired generation's pool. Reconstructing from the pinned tuple alone
 * fails closed on "deployment details could not be reconstructed" for every pre-roll deposit.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { SIPADepositRecord } from "@obsidion/front-core"

const IMPLEMENTATION = `0x${"9a".repeat(20)}` as Address
const FACTORY = `0x${"7d".repeat(20)}` as Address
const FEE_STORE = `0x${"4e".repeat(20)}` as Address
const V3_POOL = `0x${"2c".repeat(20)}` as Address
const V6_POOL = `0x${"5c".repeat(20)}` as Address
const ROLLUP = "1821665230"

const sdk = vi.hoisted(() => ({ readDepositSIPAImplementation: vi.fn() }))

// Partial: front-core imports plenty else from the sdk, so only the factory read is replaced.
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readDepositSIPAImplementation: sdk.readDepositSIPAImplementation,
}))
vi.mock("../src/features/deposit/l1Wallet", () => ({ getL1Clients: vi.fn() }))
vi.mock("../src/platform/desktopBridge", () => ({
  isDesktopL1SubmitActive: () => false,
  submitViaDesktopBridge: vi.fn(),
}))
// No pending registration for this SIPA, so the registration candidate is not in play.
vi.mock("../src/features/onboarding/webRegistration", () => ({
  registrationRecordForSipa: () => null,
}))

const { recoveryDeployment } = await import("../src/features/deposit/sipaRecovery")

const generation = (pool: Address, portal: string): OxideEnvTuple =>
  ({
    portal,
    pool,
    sipaFactory: FACTORY,
    depositFeeStore: FEE_STORE,
    rollupVersion: ROLLUP,
  } as unknown as OxideEnvTuple)

const record = {
  sipaAddress: `0x${"11".repeat(20)}`,
  recipientHash: `0x${"ab".repeat(32)}`,
  recoveryAddress: `0x${"cd".repeat(20)}`,
} as unknown as SIPADepositRecord

const poolsOf = (candidates: { args: { depositPool: Address } }[]) =>
  [...new Set(candidates.map((c) => c.args.depositPool.toLowerCase()))].sort()

beforeEach(() => {
  sdk.readDepositSIPAImplementation.mockReset()
  sdk.readDepositSIPAImplementation.mockResolvedValue(IMPLEMENTATION)
})

describe("recoveryDeployment across generations", () => {
  it("offers a candidate under every generation's pool, not just the pinned one", async () => {
    const deployment = await recoveryDeployment({} as never, record, [
      generation(V6_POOL, "0xv6"),
      generation(V3_POOL, "0xv3"),
    ])

    expect(poolsOf(deployment.candidates as never)).toEqual(
      [V3_POOL.toLowerCase(), V6_POOL.toLowerCase()].sort(),
    )
  })

  it("reads each factory once however many generations share it", async () => {
    await recoveryDeployment({} as never, record, [
      generation(V6_POOL, "0xv6"),
      generation(V3_POOL, "0xv3"),
    ])
    expect(sdk.readDepositSIPAImplementation).toHaveBeenCalledTimes(1)
  })

  it("skips a generation whose implementation cannot be read rather than failing the rest", async () => {
    sdk.readDepositSIPAImplementation.mockRejectedValueOnce(new Error("rpc down"))
    const deployment = await recoveryDeployment({} as never, record, [generation(V6_POOL, "0xv6")])
    expect(deployment.candidates).toEqual([])
  })

  it("skips a generation missing the fields the address derives from", async () => {
    const incomplete = { portal: "0xv3", rollupVersion: ROLLUP } as unknown as OxideEnvTuple
    const deployment = await recoveryDeployment({} as never, record, [
      generation(V6_POOL, "0xv6"),
      incomplete,
    ])
    expect(poolsOf(deployment.candidates as never)).toEqual([V6_POOL.toLowerCase()])
  })
})
