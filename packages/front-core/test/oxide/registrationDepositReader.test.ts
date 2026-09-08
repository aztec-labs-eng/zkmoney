import { describe, expect, it, vi } from "vitest"
import type { PublicClient } from "viem"
import { createRegistrationDepositReader } from "../../src/oxide/oxideRegistrationDeps"

const REGISTRY = "0x0000000000000000000000000000000000000e40"
const REGISTRATION_IMPL = "0x0000000000000000000000000000000000000fee"
const TOKEN = "0x00000000000000000000000000000000000000da"
const DAI = 10n ** 18n

/** Chain stub: registry immutables + the registration implementation's `depositFee()` skim. */
function client(values: { min: bigint; fee: bigint; skim: bigint; fail?: boolean }) {
  const readContract = vi.fn(async ({ address, functionName }: never) => {
    if ((address as string).toLowerCase() === REGISTRY) {
      if (values.fail) throw new Error("registry read refused")
      return functionName === "REGISTRATION_MIN" ? values.min : values.fee
    }
    return values.skim
  })
  return { client: { readContract } as unknown as PublicClient, readContract }
}

describe("registration deposit floor", () => {
  it("prices the registry's own requirement from the chain immutables", async () => {
    const { client: publicClient } = client({ min: 10n * DAI, fee: 1n * DAI, skim: DAI / 4n })
    const reader = createRegistrationDepositReader({
      publicClient,
      registrationImplementation: REGISTRATION_IMPL,
      registry: REGISTRY,
    })
    // 5 DAI against the 11 floor is the bug this guards: min+fee, not the mirrored constants.
    expect(await reader.floor(TOKEN, "0xacc1")).toBe(11n * DAI)
  })

  it("prices the floor off an account's signed terms, immutables for everyone else", async () => {
    const { client: publicClient } = client({ min: 10n * DAI, fee: 1n * DAI, skim: DAI / 4n })
    const reader = createRegistrationDepositReader({
      publicClient,
      registrationImplementation: REGISTRATION_IMPL,
      registry: REGISTRY,
      termsFor: (account) =>
        account === "0xsigned" ? { fee: 0n, minDeposit: 2n * DAI } : undefined,
    })
    expect(await reader.floor(TOKEN, "0xsigned")).toBe(2n * DAI)
    expect(await reader.floor(TOKEN, "0xother")).toBe(11n * DAI)
  })

  it("a fully-waived signed schedule still floors at the bridge skim", async () => {
    const { client: publicClient } = client({ min: 10n * DAI, fee: 1n * DAI, skim: DAI / 4n })
    const reader = createRegistrationDepositReader({
      publicClient,
      registrationImplementation: REGISTRATION_IMPL,
      registry: REGISTRY,
      termsFor: () => ({ fee: 0n, minDeposit: 0n }),
    })
    expect(await reader.floor(TOKEN, "0xwaived")).toBe(DAI / 4n)
  })

  it("never floors below the bridge skim on a fee-less deployment", async () => {
    const { client: publicClient } = client({ min: 0n, fee: 0n, skim: DAI / 4n })
    const reader = createRegistrationDepositReader({
      publicClient,
      registrationImplementation: REGISTRATION_IMPL,
      registry: REGISTRY,
    })
    expect(await reader.floor(TOKEN, "0xacc1")).toBe(DAI / 4n)
  })

  it("caches the immutables after the first read", async () => {
    const { client: publicClient, readContract } = client({
      min: 10n * DAI,
      fee: 1n * DAI,
      skim: DAI / 4n,
    })
    const reader = createRegistrationDepositReader({
      publicClient,
      registrationImplementation: REGISTRATION_IMPL,
      registry: REGISTRY,
    })
    await reader.floor(TOKEN, "0xacc1")
    await reader.floor(TOKEN, "0xacc1")
    const registryReads = readContract.mock.calls.filter(
      ([{ address }]: never[]) => (address as string).toLowerCase() === REGISTRY,
    )
    expect(registryReads.length).toBe(2)
  })

  it("falls back to the mirrored constants when the immutables read fails, and retries later", async () => {
    const values = { min: 10n * DAI, fee: 1n * DAI, skim: DAI / 4n, fail: true }
    const { client: publicClient } = client(values)
    const reader = createRegistrationDepositReader({
      publicClient,
      registrationImplementation: REGISTRATION_IMPL,
      registry: REGISTRY,
    })
    // The mirrored constants hold the campaign spec (5 min + 10 fee DAI), so the fallback floor is 15.
    expect(await reader.floor(TOKEN, "0xacc1")).toBe(15n * DAI)
    values.fail = false
    expect(await reader.floor(TOKEN, "0xacc1")).toBe(11n * DAI)
  })
})
