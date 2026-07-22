import { afterEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"

const ORIGINAL_NETWORK = process.env.EXPO_PUBLIC_NETWORK

afterEach(() => {
  if (ORIGINAL_NETWORK === undefined) delete process.env.EXPO_PUBLIC_NETWORK
  else process.env.EXPO_PUBLIC_NETWORK = ORIGINAL_NETWORK
  vi.resetModules()
})

async function importRp(network: string | undefined) {
  vi.resetModules()
  if (network === undefined) delete process.env.EXPO_PUBLIC_NETWORK
  else process.env.EXPO_PUBLIC_NETWORK = network
  return import("../../src/platform/passkey/rp")
}

describe("passkey RP per network", () => {
  it("maps mainnet to the production RP and testnet/sandbox to the test RP", async () => {
    const { PASSKEY_RP_ID_BY_NETWORK } = await importRp(undefined)
    expect(PASSKEY_RP_ID_BY_NETWORK[Network.MAINNET]).toBe("auth.zk.money")
    expect(PASSKEY_RP_ID_BY_NETWORK[Network.TESTNET]).toBe("auth.test.zk.money")
    expect(PASSKEY_RP_ID_BY_NETWORK[Network.SANDBOX]).toBe("auth.test.zk.money")
  })

  it("resolves PASSKEY_RP_ID from EXPO_PUBLIC_NETWORK", async () => {
    expect((await importRp("mainnet")).PASSKEY_RP_ID).toBe("auth.zk.money")
    expect((await importRp("testnet")).PASSKEY_RP_ID).toBe("auth.test.zk.money")
    expect((await importRp("sandbox")).PASSKEY_RP_ID).toBe("auth.test.zk.money")
  })

  it("defaults to the test RP when EXPO_PUBLIC_NETWORK is unset", async () => {
    expect((await importRp(undefined)).PASSKEY_RP_ID).toBe("auth.test.zk.money")
  })
})

describe("network resolution leaf", () => {
  it("throws on an unknown EXPO_PUBLIC_NETWORK instead of silently defaulting", async () => {
    vi.resetModules()
    process.env.EXPO_PUBLIC_NETWORK = "mainnnet"
    await expect(import("../../src/network")).rejects.toThrow(/not a valid network/)
  })
})
