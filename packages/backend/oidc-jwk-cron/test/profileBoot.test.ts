/**
 * The cron writes to whichever OidcKeyRegistry its config names, so every way a wrong or unusable
 * profile could reach that call has to fail at boot instead.
 */

import { describe, it, expect, vi } from "vitest"
import { ConfigProfileError } from "@obsidion/config-service"
import { resolveProfileBoot, type ProfileBootEnv } from "../src/profileBoot.js"

const F32 = (n: number) => "0x" + n.toString(16).padStart(64, "0")

const PROFILE_URL = "https://config.example/profiles/staging.json"
const NODE_URL = "https://node.example"
const FACTORY = "0x2c5eabc1c0ff859900efbe47a55e8f171d6ac001"

function profileDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: "1",
    profileId: "staging",
    network: "testnet",
    publishedAt: "2026-08-11T00:00:00.000Z",
    canonical: "v5",
    shared: {
      l1ChainId: 11155111,
      xmtpEnv: "dev",
    },
    versions: {
      v5: {
        rollupVersion: "1821665230",
        nodeUrl: NODE_URL,
        l1RpcUrl: "https://l1.example",
        accountServiceUrl: "https://account.example",
        zkmoneyApiUrl: "https://api.example",
        paylinkDomain: "https://paylink.example",
        oxide: { manifestUrl: "https://manifest.example/staging.json", stack: "v5" },
        contracts: {
          accountFactory: { address: FACTORY },
          alphaAccount: { address: F32(2), classId: F32(102) },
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
  CONFIG_EXPECTED_PROFILE_ID: "staging",
  NETWORK: "testnet",
}

describe("resolveProfileBoot", () => {
  it("resolves the canonical version's node URL and contract snapshot", async () => {
    const fetchImpl = serving(profileDoc())
    const boot = await resolveProfileBoot(ENV, fetchImpl as unknown as typeof fetch)

    expect(fetchImpl).toHaveBeenCalledWith(PROFILE_URL, expect.anything())
    expect(boot.nodeUrl).toBe(NODE_URL)
    expect(boot.network).toBe("testnet")
    expect(boot.snapshot.contracts.oidcKeyRegistry?.address).toBe(F32(3))
    expect(boot.snapshot.l1.factory).toBe(FACTORY)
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
    const doc = profileDoc({ network: "mainnet", shared: { ...(profileDoc().shared as object), l1ChainId: 1 } })
    await expect(resolveProfileBoot(ENV, serving(doc) as never)).rejects.toThrow(
      /network "mainnet" but NETWORK is "testnet"/,
    )
  })

  it("names both ids when the right chain serves the wrong profile", async () => {
    const doc = profileDoc({ profileId: "staging-preview" })
    await expect(resolveProfileBoot(ENV, serving(doc) as never)).rejects.toThrow(
      /identifies as "staging-preview" but CONFIG_EXPECTED_PROFILE_ID is "staging"/,
    )
  })

  it("rejects a version whose oidcKeyRegistry is class-only, not deployed", async () => {
    const doc = profileDoc()
    const versions = doc.versions as Record<string, { contracts: Record<string, unknown> }>
    versions.v5.contracts.oidcKeyRegistry = { classId: F32(103) }

    const failure = resolveProfileBoot(ENV, serving(doc) as never)
    await expect(failure).rejects.toBeInstanceOf(ConfigProfileError)
    await expect(failure).rejects.toThrow(/no deployed oidcKeyRegistry address/)
  })

  it("rejects a version whose oidcKeyRegistry is an L1 entry, not this chain's registry", async () => {
    const doc = profileDoc()
    const versions = doc.versions as Record<string, { contracts: Record<string, unknown> }>
    versions.v5.contracts.oidcKeyRegistry = { address: "0x64196a10ae4ceff9d44b40e254c039e6dd9740e9" }

    await expect(resolveProfileBoot(ENV, serving(doc) as never)).rejects.toThrow(
      /no deployed oidcKeyRegistry address/,
    )
  })

  it("rejects a version that omits oidcKeyRegistry entirely", async () => {
    const doc = profileDoc()
    const versions = doc.versions as Record<string, { contracts: Record<string, unknown> }>
    delete versions.v5.contracts.oidcKeyRegistry

    await expect(resolveProfileBoot(ENV, serving(doc) as never)).rejects.toThrow(
      /no deployed oidcKeyRegistry address/,
    )
  })
})
