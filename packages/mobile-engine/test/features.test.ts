import { describe, expect, it } from "vitest"
import { bootFeatures } from "../src/app/features"

const SPOKE_POOL = `0x${"a2".repeat(20)}`
const PROFILE = "https://cdn.test/profiles/v1/current.json"
const EXPECTED = { profileId: "mock-v1", network: "testnet" } as const

const document = {
  schemaVersion: "1",
  profileId: "mock-v1",
  network: "testnet",
  features: {
    across: {
      apiUrl: "https://across.mock.example",
      spokePool: SPOKE_POOL,
      oxide: { exit: "mock-across-feature" },
      chains: [
        {
          chainId: 1001,
          name: "Mock chain",
          etaMinutes: 2,
          rpcUrl: "https://rpc.mock.example",
          in: [{ symbol: "ETH", native: true }],
        },
      ],
    },
  },
}

/** A fetch that answers each URL from `served`, and fails for any other. */
const serving =
  (served: Record<string, unknown>, asked: string[] = []): typeof fetch =>
  async (input) => {
    const url = String(input)
    asked.push(url)
    if (!(url in served)) throw new TypeError("Network request failed")
    return new Response(JSON.stringify(served[url]), {
      headers: { "content-type": "application/json" },
    })
  }

describe("bootFeatures", () => {
  const FEATURES_URL = "https://cdn.test/features/v1/current.json"
  const boot = (
    fetchImpl: typeof fetch,
    profileUrl = PROFILE,
    expected: { profileId: string; network: "testnet" } = EXPECTED,
  ) => {
    const warnings: string[] = []
    const booted = bootFeatures({ profileUrl, expected, fetchImpl }, (w) => warnings.push(w))
    return booted.then((read) => ({ ...read, warnings }))
  }

  it("reads the bridge's spoke pool from the features document beside the profile", async () => {
    const asked: string[] = []
    const booted = await boot(serving({ [FEATURES_URL]: document }, asked))
    expect(asked).toEqual([FEATURES_URL])
    expect(booted).toMatchObject({ unread: false, warnings: [] })
    expect(booted.features.across?.spokePool).toBe(SPOKE_POOL)
  })

  it("turns every feature off when the store is unreachable, and says a bridge may have sent a deposit", async () => {
    const booted = await boot(serving({}))
    expect(booted).toMatchObject({ features: {}, unread: true })
    expect(booted.warnings).toHaveLength(1)
  })

  it("turns every feature off for another profile's document or a profile with none beside it", async () => {
    const other = await boot(serving({ [FEATURES_URL]: document }), PROFILE, {
      ...EXPECTED,
      profileId: "mock-other-v1",
    })
    expect(other).toMatchObject({ features: {}, unread: false })
    const none = await boot(serving({}), "https://cdn.test/wallet.json")
    expect(none).toMatchObject({ features: {}, unread: false })
  })
})
