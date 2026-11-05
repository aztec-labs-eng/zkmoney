import { describe, expect, it } from "vitest"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import { primeOxideDeployment, primeOxideTuple } from "../../../src/config/oxideTuple"
import type { WebWalletConfig } from "../../../src/config/env"
import { getSkyEscrow } from "../../../src/features/savings/escrow/escrowGateway"

const DAI = "0x00000000000000000000000000000000000000d1"
const SUSDS = "0x00000000000000000000000000000000000000d2"
const MAIN_PORTAL = "0x00000000000000000000000000000000000000aa"
const SKY_PORTAL = "0x00000000000000000000000000000000000000bb"
const FACTORY = `0x${"fa".repeat(20)}`
const l2 = (byte: string) => `0x${byte.repeat(32)}`

const bridge = (key: string, token: string, portal: string, byte: string) => ({
  key,
  bridgeId: `brg-${key}-sandbox`,
  token,
  portal,
  l2Token: l2(byte),
  plainWithdrawalExecutor: `0x${byte.repeat(20)}`,
})

const manifest = (features?: unknown) => ({
  schemaVersion: "5",
  deployments: [
    {
      label: "sandbox",
      deployedAt: "2026-10-20T00:00:00.000Z",
      updatedAt: "2026-10-20T00:00:00.000Z",
      chainId: "31337",
      rollupVersion: "1",
      enclaveUrl: "http://localhost:5071/rpc",
      ...(features ? { features } : {}),
      bridges: [bridge("susds", SUSDS, SKY_PORTAL, "b2"), bridge("dai", DAI, MAIN_PORTAL, "a1")],
    },
  ],
})

const sky = (contracts: Record<string, string>) => ({
  "fea-sky-sandbox": { project: "sky", bridges: { sUsds: "brg-susds-sandbox", dai: "brg-dai-sandbox" }, contracts },
})

let profiles = 0
/** A fresh profile per call, primed with `raw`'s pinned deployment. */
function primed(raw: unknown): WebWalletConfig {
  const config = {
    oxideProfile: { manifestUrl: `http://manifest.test/${profiles++}.json`, portal: MAIN_PORTAL },
  } as WebWalletConfig
  const pinned = pinnedOxideDeployment(raw, { portal: MAIN_PORTAL })
  primeOxideDeployment(config, pinned)
  primeOxideTuple(config, pinned.pinned.tuple)
  return config
}

describe("getSkyEscrow", () => {
  it("finds the Sky feature with its factory, Main the pinned bridge, named by its feature id", async () => {
    const config = primed(
      manifest(sky({ skyWithdrawalExecutor: `0x${"e5".repeat(20)}`, skyEscrowFactory: FACTORY })),
    )
    const found = await getSkyEscrow(config)
    expect(found?.featureId).toBe("fea-sky-sandbox")
    expect(found?.factory.address.toLowerCase()).toBe(FACTORY)
    expect(found?.deployments.savings.portal.toLowerCase()).toBe(SKY_PORTAL)
    expect(found?.deployments.main.portal.toLowerCase()).toBe(MAIN_PORTAL)
  })

  it("finds none where the manifest lists no Sky feature, or one without a usable factory", async () => {
    expect(await getSkyEscrow(primed(manifest()))).toBeUndefined()
    const noFactory = sky({ skyWithdrawalExecutor: `0x${"e5".repeat(20)}` })
    expect(await getSkyEscrow(primed(manifest(noFactory)))).toBeUndefined()
  })
})
