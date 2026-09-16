import { describe, expect, it, vi } from "vitest"
import type { PublicClient } from "viem"
import { createRegistrationDepositReader } from "../../src/oxide/oxideRegistrationDeps"

const REGISTRY = "0x0000000000000000000000000000000000000e40"
const REGISTRATION_IMPL = "0x0000000000000000000000000000000000000fee"
const PORTAL = "0x0000000000000000000000000000000000000b0a"
const TOKEN = "0x00000000000000000000000000000000000000da"
const DAI = 10n ** 18n
/** The sweep's own take: the implementation's `depositFee()` plus the portal's funding cut. */
const SWEEP_FEE = DAI / 4n
const CUT = DAI / 4n
/** The least balance a sweep accepts: it refuses one that only covers its take. */
const SWEEPABLE = SWEEP_FEE + CUT + 1n

/** Chain stub: registry immutables, the implementation's `depositFee()`, the portal's cut. */
function client(values: { min: bigint; fee: bigint; fail?: boolean }) {
  const readContract = vi.fn(async ({ address, functionName }: never) => {
    if ((address as string).toLowerCase() === REGISTRY) {
      if (values.fail) throw new Error("registry read refused")
      return functionName === "REGISTRATION_MIN" ? values.min : values.fee
    }
    return (address as string).toLowerCase() === PORTAL ? CUT : SWEEP_FEE
  })
  return { client: { readContract } as unknown as PublicClient, readContract }
}

describe("registration deposit floor", () => {
  it("prices the registry's own requirement from the chain immutables", async () => {
    const { client: publicClient } = client({ min: 10n * DAI, fee: 1n * DAI })
    const reader = createRegistrationDepositReader({
      publicClient,
      registrationImplementation: REGISTRATION_IMPL,
      registry: REGISTRY,
      portal: PORTAL,
    })
    // 5 DAI against the 11 floor is the bug this guards: min+fee, not the mirrored constants.
    expect(await reader.floor(TOKEN, "0xacc1")).toBe(11n * DAI)
  })

  it("prices the floor off an account's signed terms, immutables for everyone else", async () => {
    const { client: publicClient } = client({ min: 10n * DAI, fee: 1n * DAI })
    const reader = createRegistrationDepositReader({
      publicClient,
      registrationImplementation: REGISTRATION_IMPL,
      registry: REGISTRY,
      portal: PORTAL,
      termsFor: (account) =>
        account === "0xsigned" ? { fee: 0n, minDeposit: 2n * DAI } : undefined,
    })
    expect(await reader.floor(TOKEN, "0xsigned")).toBe(2n * DAI)
    expect(await reader.floor(TOKEN, "0xother")).toBe(11n * DAI)
  })

  it("a fully-waived signed schedule still floors at the least balance the sweep accepts", async () => {
    const { client: publicClient } = client({ min: 10n * DAI, fee: 1n * DAI })
    const reader = createRegistrationDepositReader({
      publicClient,
      registrationImplementation: REGISTRATION_IMPL,
      registry: REGISTRY,
      portal: PORTAL,
      termsFor: () => ({ fee: 0n, minDeposit: 0n }),
    })
    expect(await reader.floor(TOKEN, "0xwaived")).toBe(SWEEPABLE)
  })

  it("never floors below the sweep's own take on a fee-less deployment", async () => {
    const { client: publicClient } = client({ min: 0n, fee: 0n })
    const reader = createRegistrationDepositReader({
      publicClient,
      registrationImplementation: REGISTRATION_IMPL,
      registry: REGISTRY,
      portal: PORTAL,
    })
    expect(await reader.floor(TOKEN, "0xacc1")).toBe(SWEEPABLE)
  })

  it("caches the immutables after the first read", async () => {
    const { client: publicClient, readContract } = client({ min: 10n * DAI, fee: 1n * DAI })
    const reader = createRegistrationDepositReader({
      publicClient,
      registrationImplementation: REGISTRATION_IMPL,
      registry: REGISTRY,
      portal: PORTAL,
    })
    await reader.floor(TOKEN, "0xacc1")
    await reader.floor(TOKEN, "0xacc1")
    const registryReads = readContract.mock.calls.filter(
      ([{ address }]: never[]) => (address as string).toLowerCase() === REGISTRY,
    )
    expect(registryReads.length).toBe(2)
  })

  it("falls back to the mirrored constants when the immutables read fails, and retries later", async () => {
    const values = { min: 10n * DAI, fee: 1n * DAI, fail: true }
    const { client: publicClient } = client(values)
    const reader = createRegistrationDepositReader({
      publicClient,
      registrationImplementation: REGISTRATION_IMPL,
      registry: REGISTRY,
      portal: PORTAL,
    })
    // The mirrored constants hold the campaign spec (5 min + 10 fee DAI), so the fallback floor is 15.
    expect(await reader.floor(TOKEN, "0xacc1")).toBe(15n * DAI)
    values.fail = false
    expect(await reader.floor(TOKEN, "0xacc1")).toBe(11n * DAI)
  })
})
