/**
 * getOxideTuple and getRetiredRollupSources must share exactly one manifest fetch per profile —
 * two independent fetches could observe a manifest republish in between and hand the tuple and
 * its retired siblings two different snapshots of the deployments list.
 */
import { describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import { getOxideTuple, getRetiredRollupSources } from "../src/config/oxideTuple"
import type { WebWalletConfig } from "../src/config/env"

const PORTAL = "0x1111111111111111111111111111111111111111"
const RETIRED_PORTAL = "0x5555555555555555555555555555555555555555"
const REGISTRY = "0x2222222222222222222222222222222222222222"
const REGISTRATION_CONTROLLER = "0x3333333333333333333333333333333333333333"

function deployment(overrides: Record<string, unknown> = {}) {
  return {
    label: "current",
    deployedAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    portal: PORTAL,
    token: "0x4444444444444444444444444444444444444444",
    l2Token: `0x${"11".repeat(32)}`,
    enclaveUrl: "https://enclave.example/rpc",
    rollupVersion: "7",
    chainId: "1",
    nameRegistry: REGISTRY,
    accountFactory: "0x6666666666666666666666666666666666666666",
    namePortal: "0x7777777777777777777777777777777777777777",
    registrationController: REGISTRATION_CONTROLLER,
    ...overrides,
  }
}

function fetchImplFor(deployments: Record<string, unknown>[]) {
  return vi.fn(async () => ({
    ok: true,
    json: async () => ({ schemaVersion: "4", deployments }),
  }))
}

/** Serves each manifest once, in order. */
function fetchSequence(...manifests: Record<string, unknown>[][]) {
  const fetchImpl = vi.fn()
  for (const deployments of manifests) {
    fetchImpl.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ schemaVersion: "4", deployments }),
    })
  }
  return fetchImpl
}

function configFor(manifestUrl: string, fetchImpl: unknown): WebWalletConfig {
  return {
    network: Network.TESTNET,
    oxideProfile: { manifestUrl, portal: PORTAL, fetchImpl },
  } as unknown as WebWalletConfig
}

const retiredOn = (rollupVersion: string) =>
  deployment({ label: `retired-${rollupVersion}`, portal: RETIRED_PORTAL, rollupVersion })

describe("getOxideTuple + getRetiredRollupSources", () => {
  it("fetch the manifest exactly once for one profile read, not once per consumer", async () => {
    const fetchImpl = fetchImplFor([
      deployment(),
      deployment({ label: "retired", portal: RETIRED_PORTAL, rollupVersion: "6" }),
    ])
    const config = {
      network: Network.TESTNET,
      oxideProfile: {
        manifestUrl: "https://oxide.example/shared-fetch.json",
        portal: PORTAL,
        fetchImpl,
      },
    } as unknown as WebWalletConfig

    const [tuple, retired] = await Promise.all([
      getOxideTuple(config),
      getRetiredRollupSources(config),
    ])

    expect(tuple.rollupVersion).toBe("7")
    expect(retired.map((t) => t.rollupVersion)).toEqual(["6"])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it("fetch again for the retired siblings after a malformed one, leaving the cached tuple alone", async () => {
    const fetchImpl = fetchSequence(
      [deployment(), retiredOn("six")],
      [deployment(), retiredOn("6")],
    )
    const config = configFor("https://oxide.example/retired-retry.json", fetchImpl)

    const tuple = await getOxideTuple(config)
    await expect(getRetiredRollupSources(config)).rejects.toThrow(/rollupVersion/)

    const retired = await getRetiredRollupSources(config)
    expect(retired.map((t) => t.rollupVersion)).toEqual(["6"])
    expect(await getOxideTuple(config)).toBe(tuple)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it("never serve retired siblings from an older fetch than the profile's current manifest", async () => {
    const fetchA = fetchSequence([deployment(), retiredOn("6")], [deployment(), retiredOn("5")])
    const profileA = configFor("https://oxide.example/profile-a.json", fetchA)
    const profileB = configFor(
      "https://oxide.example/profile-b.json",
      fetchSequence([deployment()]),
    )

    await Promise.all([getOxideTuple(profileA), getRetiredRollupSources(profileA)])
    await getOxideTuple(profileB)
    await getOxideTuple(profileA)

    const retired = await getRetiredRollupSources(profileA)
    expect(retired.map((t) => t.rollupVersion)).toEqual(["5"])
    expect(fetchA).toHaveBeenCalledTimes(2)
  })
})
