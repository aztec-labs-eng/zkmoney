/**
 * Requires `pnpm sandbox:up`. The newest sandbox deployment routes every bridge through one forwarding table, which
 * this reads on L1 for each bridge's token.
 * Run: pnpm --dir packages/sdk test:paylink-relayer test/sandbox/forwardingTable.relayer.test.ts
 */
import { expect, it } from "vitest"
import { createPublicClient, http, type Address } from "viem"
import { foundry } from "viem/chains"
import { SipaIntent, readForwardingTableRow } from "@oxide/l1-contracts"
import { oxideManifestEntries } from "@obsidion/core/oxide"

const ZERO = /^0x0{40}$/i
const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase()

it("lists one row for each bridge of the newest deployment, in one table", async () => {
  const url = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Sandbox manifest ${url}: HTTP ${response.status}`)
  const manifest = (await response.json()) as { deployments: Record<string, unknown>[] }
  const entries = oxideManifestEntries(manifest)
  const bridges = entries.filter((entry) => entry.label === entries.at(-1)?.label)
  expect(bridges.length).toBeGreaterThanOrEqual(2)
  const [table, ...others] = new Set(bridges.map((bridge) => String(bridge.forwardingTable)))
  expect(others).toEqual([])
  expect(new Set(bridges.map((bridge) => String(bridge.depositSubsidy).toLowerCase())).size).toBe(
    bridges.length,
  )

  const client = createPublicClient({
    chain: foundry,
    transport: http(process.env.L1_RPC_URL ?? "http://localhost:8545"),
  })
  const rowOf = (token: unknown, intent: SipaIntent) =>
    readForwardingTableRow(client as never, table as Address, token as Address, intent)
  const rows = await Promise.all(bridges.map((bridge) => rowOf(bridge.token, SipaIntent.Deposit)))
  rows.forEach((row, i) => {
    expect(row?.portal.toLowerCase()).toBe(String(bridges[i]!.portal).toLowerCase())
    expect(row?.sweepTip).toBeGreaterThan(0n)
  })
  const [beneficiary, ...more] = new Set(rows.map((row) => row!.beneficiary.toLowerCase()))
  expect(more).toEqual([])
  expect(beneficiary).not.toMatch(ZERO)
  expect(rows.some((row) => row!.beneficiaryFee > 0n)).toBe(true)

  // Names register in the fee token alone.
  const feeBridge = bridges.find((bridge) => same(bridge.token, bridge.feeToken))
  expect(feeBridge).toBeDefined()
  expect(await rowOf(feeBridge!.token, SipaIntent.Registration)).toBeDefined()
  for (const bridge of bridges.filter((b) => b !== feeBridge)) {
    expect(await rowOf(bridge.token, SipaIntent.Registration)).toBeUndefined()
  }

  // A feature binds bridges of its own deployment.
  const ids = new Set(bridges.map((bridge) => bridge.bridgeId))
  const deployment = manifest.deployments.at(-1)!
  for (const feature of Object.values(
    (deployment.features ?? {}) as Record<string, { bridges: object }>,
  )) {
    for (const id of Object.values(feature.bridges)) expect(ids).toContain(id)
  }
})
