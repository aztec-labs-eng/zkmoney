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
})
