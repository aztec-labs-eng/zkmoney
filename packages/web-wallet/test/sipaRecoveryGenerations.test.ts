/**
 * Recovery reconstructs an undeployed deposit across EVERY generation on the rollup, not just the
 * pinned one. A roll keeps the rollup version and deploys a new pool with its own blessed
 * implementation, and the implementation is one of the words the SIPA address commits to — so a
 * deposit taken before the roll is only reproducible under the retired generation. Reconstructing
 * from the pinned tuple alone fails closed on "deployment details could not be reconstructed" for
 * every pre-roll deposit.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { SIPADepositRecord } from "@obsidion/front-core"

const V7_IMPLEMENTATION = `0x${"9a".repeat(20)}` as Address
const V8_IMPLEMENTATION = `0x${"9b".repeat(20)}` as Address
const FACTORY = `0x${"7d".repeat(20)}` as Address
const V7_POOL = `0x${"2c".repeat(20)}` as Address
const V8_POOL = `0x${"5c".repeat(20)}` as Address
const ROLLUP = "1821665230"

const V7_REGISTRATION = `0x${"8a".repeat(20)}` as Address
const V8_REGISTRATION = `0x${"8b".repeat(20)}` as Address

const fc = vi.hoisted(() => ({
  depositSipaImplementation: vi.fn(),
  registrationSipaImplementation: vi.fn(),
}))

// Partial: only the memoized pointer reads are replaced.
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  depositSipaImplementation: fc.depositSipaImplementation,
  registrationSipaImplementation: fc.registrationSipaImplementation,
}))
vi.mock("../src/features/deposit/l1Wallet", () => ({ getL1Clients: vi.fn() }))
vi.mock("../src/platform/desktopBridge", () => ({
  isDesktopL1SubmitActive: () => false,
  submitViaDesktopBridge: vi.fn(),
}))
// No pending registration for this SIPA, so the registration candidates are not in play.
vi.mock("../src/features/onboarding/webRegistration", () => ({
  registrationRecordForSipa: () => null,
}))

const { recoveryDeployment } = await import("../src/features/deposit/sipaRecovery")

const generation = (pool: Address, portal: string): OxideEnvTuple =>
  ({ portal, pool, sipaFactory: FACTORY, rollupVersion: ROLLUP } as unknown as OxideEnvTuple)

const record = {
  sipaAddress: `0x${"11".repeat(20)}`,
  recipientHash: `0x${"ab".repeat(32)}`,
  recoveryAddress: `0x${"cd".repeat(20)}`,
} as unknown as SIPADepositRecord

const implementationsOf = (candidates: { args: { implementation: Address } }[]) =>
  [...new Set(candidates.map((c) => c.args.implementation.toLowerCase()))].sort()

beforeEach(() => {
  fc.depositSipaImplementation.mockReset()
  fc.depositSipaImplementation.mockImplementation(async (_client, _factory, pool: Address) =>
    pool === V7_POOL ? V7_IMPLEMENTATION : V8_IMPLEMENTATION,
  )
  fc.registrationSipaImplementation.mockReset()
  fc.registrationSipaImplementation.mockImplementation(async (_client, _factory, pool: Address) =>
    pool === V7_POOL ? V7_REGISTRATION : V8_REGISTRATION,
  )
})

describe("recoveryDeployment across generations", () => {
  it("offers a candidate under every generation's implementation, not just the pinned one", async () => {
    const deployment = await recoveryDeployment({} as never, record, [
      generation(V8_POOL, "0xv8"),
      generation(V7_POOL, "0xv7"),
    ])
    expect(implementationsOf(deployment.candidates as never)).toEqual(
      [V7_IMPLEMENTATION.toLowerCase(), V8_IMPLEMENTATION.toLowerCase()].sort(),
    )
  })

  it("reads the pointer of each generation's own pool", async () => {
    await recoveryDeployment({} as never, record, [
      generation(V8_POOL, "0xv8"),
      generation(V7_POOL, "0xv7"),
    ])
    expect(fc.depositSipaImplementation.mock.calls.map((c) => c[2])).toEqual([V8_POOL, V7_POOL])
  })

  it("skips a generation whose implementation cannot be read rather than failing the rest", async () => {
    fc.depositSipaImplementation.mockRejectedValueOnce(new Error("rpc down"))
    const deployment = await recoveryDeployment({} as never, record, [
      generation(V8_POOL, "0xv8"),
      generation(V7_POOL, "0xv7"),
    ])
    expect(implementationsOf(deployment.candidates as never)).toEqual([V7_IMPLEMENTATION])
  })

  it("rebuilds a registration record from its stored intent hash under every generation", async () => {
    const registration = {
      ...record,
      intent: "registration",
      intentHash: `0x${"77".repeat(32)}`,
    } as unknown as SIPADepositRecord
    const deployment = await recoveryDeployment({} as never, registration, [
      generation(V8_POOL, "0xv8"),
      generation(V7_POOL, "0xv7"),
    ])
    expect(implementationsOf(deployment.candidates as never)).toEqual(
      [V7_REGISTRATION.toLowerCase(), V8_REGISTRATION.toLowerCase()].sort(),
    )
    expect(
      (deployment.candidates as { args: { resweepable: boolean } }[]).every(
        (c) => !c.args.resweepable,
      ),
    ).toBe(true)
  })

  it("skips a generation missing the fields the address derives from", async () => {
    const incomplete = { portal: "0xv3", rollupVersion: ROLLUP } as unknown as OxideEnvTuple
    const deployment = await recoveryDeployment({} as never, record, [
      generation(V8_POOL, "0xv8"),
      incomplete,
    ])
    expect(implementationsOf(deployment.candidates as never)).toEqual([V8_IMPLEMENTATION])
  })
})
