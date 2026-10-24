import { expect, it, vi } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, PublicClient } from "@aztec/viem"
import { readMetadataDestination } from "../../src/services/metadataMigration.js"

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
  namePortal: addr(8),
  token: addr(9),
  depositSubsidy: addr(10),
  operationExecutor: addr(11),
} as unknown as OxideEnvTuple

it("takes the destination token from the portal's asset", async () => {
  const susds = addr(20)
  const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
    if (functionName === "UNDERLYING") return susds
    throw new Error(`unexpected read ${functionName}`)
  })
  const client = { readContract } as unknown as PublicClient
  const destination = await readMetadataDestination(client, tuple)
  expect(destination.token.toLowerCase()).toBe(susds.toLowerCase())
  expect(destination).not.toHaveProperty("implementation")
  expect(tuple.token).toBe(addr(9))
})

it("does not use the manifest token when the portal asset read fails", async () => {
  const client = {
    readContract: async () => {
      throw new Error("RPC unavailable")
    },
  } as unknown as PublicClient
  await expect(readMetadataDestination(client, tuple)).rejects.toThrow("RPC unavailable")
})
