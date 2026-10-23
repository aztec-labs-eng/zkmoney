import { expect, it, vi } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, PublicClient } from "@aztec/viem"
import {
  readBridgeDestination,
  readMetadataDestination,
  readMetadataUpdateFee,
  readOrdinaryDepositFee,
  StalePlanError,
} from "../../src/services/metadataMigration.js"

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address

const tuple = {
  chainId: 1,
  rollupVersion: 7,
  registry: addr(1),
  accountMetadataRegistry: addr(2),
  registrationController: addr(3),
  sipaFactory: addr(4),
  forwardingTable: addr(5),
  portal: addr(6),
  updateMetadataSIPAImplementation: addr(7),
  namePortal: addr(8),
  token: addr(9),
  depositSubsidy: addr(10),
  operationExecutor: addr(11),
} as unknown as OxideEnvTuple

it("routes metadata and ordinary sweeps through the portal's asset", async () => {
  const susds = addr(20)
  const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
    if (functionName === "UNDERLYING") return susds
    if (functionName === "rowFor") return [tuple.portal, addr(0), 1n, 2n]
    return 10n ** 24n
  })
  const client = { readContract } as unknown as PublicClient
  const destination = await readMetadataDestination(client, tuple)
  expect(destination.token.toLowerCase()).toBe(susds.toLowerCase())
  expect(tuple.token).toBe(addr(9))
  await expect(readMetadataUpdateFee(client, destination)).resolves.toBe(3n)
  await expect(readOrdinaryDepositFee(client, destination)).resolves.toBe(3n)
  const rows = readContract.mock.calls
    .map(([request]) => request as { functionName: string; args?: unknown[] })
    .filter((request) => request.functionName === "rowFor")
  expect(rows).toHaveLength(2)
  for (const row of rows) expect(row.args?.[0]).toBe(susds)
})

it("does not use the manifest token when the portal asset read fails", async () => {
  const client = {
    readContract: async () => {
      throw new Error("RPC unavailable")
    },
  } as unknown as PublicClient
  await expect(readMetadataDestination(client, tuple)).rejects.toThrow("RPC unavailable")
})

it("refuses a table that routes deposits to another portal", async () => {
  const table = (portal: Address) =>
    ({
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "rowFor" ? [portal, addr(0), 1n, 2n] : 10n ** 24n,
    } as unknown as PublicClient)
  const route = { forwardingTable: addr(20), token: addr(31), portal: addr(30) }
  expect(await readOrdinaryDepositFee(table(addr(30)), route)).toBe(3n)
  await expect(readOrdinaryDepositFee(table(addr(5)), route)).rejects.toBeInstanceOf(StalePlanError)
})

it("reads the bridge a rotation sweeps on without the metadata-update SIPA", async () => {
  const { updateMetadataSIPAImplementation: _, ...bare } = tuple as unknown as Record<
    string,
    unknown
  >
  const client = {
    readContract: async () => addr(20),
  } as unknown as PublicClient
  const bridge = await readBridgeDestination(client, bare as unknown as OxideEnvTuple)
  expect(bridge.token.toLowerCase()).toBe(addr(20).toLowerCase())
  expect("implementation" in bridge).toBe(false)
  await expect(readMetadataDestination(client, bare as unknown as OxideEnvTuple)).rejects.toThrow(
    "updateMetadataSIPAImplementation",
  )
})
