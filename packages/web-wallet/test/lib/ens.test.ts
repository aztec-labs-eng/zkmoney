// @vitest-environment node
/** The active L1's ENS client: present only on a chain with an ENS registry. */
import { describe, expect, it } from "vitest"
import type { PublicClient } from "viem"
import { resolveBootConfig } from "../../src/config/env"
import { ensClient } from "../../src/lib/ens"
import { serve, testnetProfile } from "../fixtures/sandboxProfile"
import { seedBootConfig } from "../support/seedBootConfig"

describe("ensClient", () => {
  it("is null on a local chain", async () => {
    await seedBootConfig()
    expect(ensClient()).toBeNull()
  })

  it("is a client of the configured chain on Sepolia", async () => {
    await resolveBootConfig({
      env: {
        VITE_NETWORK: "testnet",
        VITE_CONFIG_PROFILE_URL: "https://cdn.zk.money/profiles/v5/current.json",
        VITE_CONFIG_EXPECTED_PROFILE_ID: "staging-v5",
      },
      fetchImpl: serve(testnetProfile()),
    })
    const client = ensClient() as unknown as PublicClient | null
    expect(client?.chain?.id).toBe(11155111)
  })
})
