/**
 * Requires `pnpm sandbox:up`. The newest sandbox deployment routes every bridge through one forwarding table, which
 * this reads on L1 for each bridge's token.
 * Run: pnpm --dir packages/sdk test:paylink-relayer test/sandbox/forwardingTable.relayer.test.ts
 */
import { expect, it } from "vitest"
import { createPublicClient, http, type Address } from "viem"
import { foundry } from "viem/chains"
import { SipaIntent } from "@obsidion/l1-contracts/intent_sipa.js"
import { readForwardingTableRow } from "@obsidion/l1-contracts/forwarding_table.js"
import {
  feeTokenBridge,
  featureBridge,
  oxideManifestGroups,
  pinnedOxideDeployment,
} from "@obsidion/core/oxide"
import { sipaRowKey, type TypedIntent } from "../../src/services/sipa/sipaGeneration.js"

const ZERO = /^0x0{40}$/i

it("lists one row for each bridge of the newest deployment, in one table", async () => {
  const url = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Sandbox manifest ${url}: HTTP ${response.status}`)
  const manifest: unknown = await response.json()
  const newest = String(oxideManifestGroups(manifest).at(-1)?.[0]?.portal)
  const { deployment } = pinnedOxideDeployment(manifest, { portal: newest })
  const { bridges, forwardingTable: table } = deployment
  expect(bridges.length).toBeGreaterThanOrEqual(2)
  expect(table).toBeDefined()
  const subsidies = new Set(bridges.map((bridge) => bridge.tuple.depositSubsidy?.toLowerCase()))
  expect(subsidies.size).toBe(bridges.length)

  const client = createPublicClient({
    chain: foundry,
    transport: http(process.env.L1_RPC_URL ?? "http://localhost:8545"),
  })
  const rowOf = (bridge: (typeof bridges)[number], intent: TypedIntent) =>
    readForwardingTableRow(
      client as never,
      table as Address,
      bridge.underlying as Address,
      sipaRowKey(bridge.tuple, intent),
    )
  const rows = await Promise.all(bridges.map((bridge) => rowOf(bridge, SipaIntent.Deposit)))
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
  expect(await rowOf(feeBridge!, SipaIntent.Registration)).toBeDefined()
  for (const bridge of bridges.filter((b) => b !== feeBridge)) {
    expect(await rowOf(bridge, SipaIntent.Registration)).toBeUndefined()
  }

  // A feature binds bridges of its own deployment.
  for (const feature of deployment.features ?? []) {
    for (const role of Object.keys(feature.bridges)) {
      expect(featureBridge(deployment, feature, role)).toBeDefined()
    }
  }
})
