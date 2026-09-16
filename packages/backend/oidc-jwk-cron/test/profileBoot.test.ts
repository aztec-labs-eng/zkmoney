/**
 * The cron writes to whichever OidcKeyRegistry its config names, so every way a wrong or unusable
 * profile could reach that call has to fail at boot instead.
 */

import { describe, it, expect, vi } from "vitest"
import { ConfigProfileError } from "@obsidion/config-client"
import { profileBootEnv, resolveProfileBoot, type ProfileBootEnv } from "../src/profileBoot.js"

const F32 = (n: number) => "0x" + n.toString(16).padStart(64, "0")

const PROFILE_URL = "https://config.example/profiles/v5/current.json"
const NODE_URL = "https://node.example"
const FACTORY = "0x2c5eabc1c0ff859900efbe47a55e8f171d6ac001"

function profileDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    profileId: "staging-v5",
    network: "testnet",
    publishedAt: "2026-08-11T00:00:00.000Z",
    shared: {
      l1ChainId: 11155111,
      xmtpEnv: "dev",
      rollupVersion: "1821665230",
    },
    current: "0.0.1",
    versions: {
      "0.0.1": {
        schemaVersion: "1",
        deployedAt: "2026-08-10T00:00:00.000Z",
        nodeUrl: NODE_URL,
        l1RpcUrl: "https://l1.example",
        accountServiceUrl: "https://account.example",
        zkmoneyApiUrl: "https://api.example",
        paylinkDomain: "https://paylink.example",
        oxide: {
          manifestUrl: "https://manifest.example/staging.v4.json",
          portal: "0x92308cE04e2416f20b03e941a14F9238C3603334",
        },
        contracts: {
          accountFactory: { address: FACTORY },
          obsidionAccountAlpha: { classId: F32(102) },
          oidcKeyRegistry: { address: F32(3), classId: F32(103) },
          sponsorFPC: { address: F32(4), classId: F32(104) },
        },
      },
    },
    ...overrides,
  }
}

function serving(doc: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(doc), { status: 200 }))
}

const ENV: ProfileBootEnv = {
  CONFIG_PROFILE_URL: PROFILE_URL,
  CONFIG_EXPECTED_PROFILE_ID: "staging-v5",
  NETWORK: "testnet",
}

describe("profileBootEnv", () => {
  it("forwards every key the boot reads, so a composition root cannot drop the pin", () => {
    const built = profileBootEnv(
      {
        CONFIG_PROFILE_URL: PROFILE_URL,
        CONFIG_EXPECTED_PROFILE_ID: "staging-v5",
        CONFIG_VERSION: "0.0.1",
        UNRELATED: "x",
      },
      "testnet",
    )
    expect(built).toEqual({
      CONFIG_PROFILE_URL: PROFILE_URL,
      CONFIG_EXPECTED_PROFILE_ID: "staging-v5",
      CONFIG_VERSION: "0.0.1",
      NETWORK: "testnet",
    })
  })
})

describe("resolveProfileBoot", () => {
  it("resolves the live version's node URL and contract snapshot", async () => {
    const fetchImpl = serving(profileDoc())
    const boot = await resolveProfileBoot(ENV, fetchImpl as unknown as typeof fetch)

    expect(fetchImpl).toHaveBeenCalledWith(PROFILE_URL, expect.anything())
    expect(boot.nodeUrl).toBe(NODE_URL)
    expect(boot.network).toBe("testnet")
    expect(boot.snapshot.contracts.oidcKeyRegistry?.address).toBe(F32(3))
  })

  it("pins a version through CONFIG_VERSION, for both the node URL and the snapshot", async () => {
    const doc = profileDoc()
    const versions = doc.versions as Record<string, any>
    versions["0.0.2"] = {
      ...versions["0.0.1"],
      nodeUrl: "https://newer-node.example",
      contracts: {
        ...versions["0.0.1"].contracts,
        oidcKeyRegistry: { address: F32(9), classId: F32(103) },
      },
    }
    doc.current = "0.0.2"

    const fetchImpl = serving(doc)
    const boot = await resolveProfileBoot({ ...ENV, CONFIG_VERSION: "0.0.1" }, fetchImpl as never)
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://config.example/profiles/v5/0.0.1.json",
      expect.anything(),
    )
    expect(boot.nodeUrl).toBe(NODE_URL)
    expect(boot.snapshot.contracts.oidcKeyRegistry?.address).toBe(F32(3))
  })

  it("refuses to start without a profile URL, before reaching for one", async () => {
    const fetchImpl = serving(profileDoc())
    await expect(
      resolveProfileBoot({ ...ENV, CONFIG_PROFILE_URL: undefined }, fetchImpl as never),
    ).rejects.toThrow(/CONFIG_PROFILE_URL is required/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("refuses to start without an expected profile id", async () => {
    const fetchImpl = serving(profileDoc())
    await expect(
      resolveProfileBoot({ ...ENV, CONFIG_EXPECTED_PROFILE_ID: undefined }, fetchImpl as never),
    ).rejects.toThrow(/CONFIG_EXPECTED_PROFILE_ID is required/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("names both networks when the profile is for another chain", async () => {
    const doc = profileDoc({
      network: "mainnet",
      shared: { ...(profileDoc().shared as object), l1ChainId: 1 },
    })
    // A mainnet document must carry the oxide pin to parse at all; this test is about identity.
    const versions = doc.versions as Record<string, { oxide: Record<string, unknown> }>
    versions["0.0.1"].oxide.expectedGitSha = "c".repeat(40)
    await expect(resolveProfileBoot(ENV, serving(doc) as never)).rejects.toThrow(
      /network "mainnet" but NETWORK is "testnet"/,
    )
  })

  it("names both ids when the right chain serves the wrong profile", async () => {
    const doc = profileDoc({ profileId: "staging-preview" })
    await expect(resolveProfileBoot(ENV, serving(doc) as never)).rejects.toThrow(
      /identifies as "staging-preview" but CONFIG_EXPECTED_PROFILE_ID is "staging-v5"/,
    )
  })

  it("rejects a version whose oidcKeyRegistry is class-only, not deployed", async () => {
    const doc = profileDoc()
    const versions = doc.versions as Record<string, { contracts: Record<string, unknown> }>
    versions["0.0.1"].contracts.oidcKeyRegistry = { classId: F32(103) }

    const failure = resolveProfileBoot(ENV, serving(doc) as never)
    await expect(failure).rejects.toBeInstanceOf(ConfigProfileError)
    await expect(failure).rejects.toThrow(/no deployed oidcKeyRegistry address/)
  })

  it("rejects a version whose oidcKeyRegistry is an L1 entry, not this chain's registry", async () => {
    const doc = profileDoc()
    const versions = doc.versions as Record<string, { contracts: Record<string, unknown> }>
    versions["0.0.1"].contracts.oidcKeyRegistry = {
      address: "0x64196a10ae4ceff9d44b40e254c039e6dd9740e9",
    }

    await expect(resolveProfileBoot(ENV, serving(doc) as never)).rejects.toThrow(
      /no deployed oidcKeyRegistry address/,
    )
  })

  it("rejects a version that omits oidcKeyRegistry entirely", async () => {
    const doc = profileDoc()
    const versions = doc.versions as Record<string, { contracts: Record<string, unknown> }>
    delete versions["0.0.1"].contracts.oidcKeyRegistry

    await expect(resolveProfileBoot(ENV, serving(doc) as never)).rejects.toThrow(
      /no deployed oidcKeyRegistry address/,
    )
  })
})
