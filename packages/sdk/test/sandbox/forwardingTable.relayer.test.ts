/**
 * Requires `pnpm sandbox:up`. The newest sandbox deployment routes every bridge through one forwarding table, which
 * this reads on L1 for each bridge's token.
 * Run: pnpm --dir packages/sdk test:paylink-relayer test/sandbox/forwardingTable.relayer.test.ts
 */
import { expect, it } from "vitest"
import { createPublicClient, http, type Address } from "viem"
import { foundry } from "viem/chains"
import { readForwardingTableRow } from "@oxide/l1-contracts"
import {
  feeTokenBridge,
  featureBridge,
  oxideManifestGroups,
  pinnedOxideDeployment,
} from "@obsidion/core/oxide"

const ZERO = /^0x0{40}$/i

it("lists one row for each bridge of the newest deployment, in one table", async () => {
  const url = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Sandbox manifest ${url}: HTTP ${response.status}`)
  const manifest: unknown = await response.json()
  const newest = String(oxideManifestGroups(manifest).at(-1)?.[0]?.portal)
  const { deployment } = pinnedOxideDeployment(manifest, { portal: newest })
  const { bridges, forwardingTable: table, sipaFactories } = deployment
  expect(bridges.length).toBeGreaterThanOrEqual(2)
  expect(table).toBeDefined()
  expect(sipaFactories?.deposit).toBeDefined()
  expect(sipaFactories?.registration).toBeDefined()
  const subsidies = new Set(bridges.map((bridge) => bridge.tuple.depositSubsidy?.toLowerCase()))
  expect(subsidies.size).toBe(bridges.length)

  const client = createPublicClient({
    chain: foundry,
    transport: http(process.env.L1_RPC_URL ?? "http://localhost:8545"),
  })
  const rowOf = (token: string, sipaFactory: string | undefined) =>
    readForwardingTableRow(
      client as never,
      table as Address,
      token as Address,
      sipaFactory as Address,
    )
  const rows = await Promise.all(
    bridges.map((bridge) => rowOf(bridge.underlying, sipaFactories?.deposit)),
  )
  rows.forEach((row, i) => {
    expect(row?.portal.toLowerCase()).toBe(bridges[i]!.portal.toLowerCase())
    expect(row?.sweepTip).toBeGreaterThan(0n)
  })
  const [beneficiary, ...more] = new Set(rows.map((row) => row!.beneficiary.toLowerCase()))
  expect(more).toEqual([])
  expect(beneficiary).not.toMatch(ZERO)
  expect(rows.some((row) => row!.beneficiaryFee > 0n)).toBe(true)

  // Names register in the fee token alone.
  const feeBridge = feeTokenBridge(deployment)
  expect(feeBridge).toBeDefined()
  expect(await rowOf(feeBridge!.underlying, sipaFactories?.registration)).toBeDefined()
  for (const bridge of bridges.filter((b) => b !== feeBridge)) {
    expect(await rowOf(bridge.underlying, sipaFactories?.registration)).toBeUndefined()
  }

  // A feature binds bridges of its own deployment.
  for (const feature of deployment.features ?? []) {
    for (const role of Object.keys(feature.bridges)) {
      expect(featureBridge(deployment, feature, role)).toBeDefined()
    }
  }
})
