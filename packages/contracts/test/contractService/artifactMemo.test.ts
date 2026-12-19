/**
 * A page parses each bundled artifact once and hashes each artifact's class once, however often a
 * read resolves them: on a phone each costs tens to hundreds of ms.
 */
import { describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ classHashes: 0 }))
vi.mock("@aztec-labs/stdlib/contract", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aztec-labs/stdlib/contract")>()
  return {
    ...actual,
    getContractClassFromArtifact: (
      ...args: Parameters<typeof actual.getContractClassFromArtifact>
    ) => {
      h.classHashes++
      return actual.getContractClassFromArtifact(...args)
    },
  }
})

import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { FetchFunction } from "@obsidion/core/types"
import { ContractService, DEFAULT_CONTRACTS, Network, NodeContractServiceStorage } from "../../src"

const explodingFetch: FetchFunction = async (url) => {
  throw new Error(`Unexpected network call (${url})`)
}

function buildService() {
  return new ContractService(
    new NodeContractServiceStorage(Network.TESTNET),
    undefined as never,
    undefined as never,
    Network.TESTNET,
    { fetchFunction: explodingFetch, source: "local-ledger", oxideEnvProfile: null },
  )
}

describe("bundled artifacts", () => {
  it("are parsed once per page", async () => {
    const service = buildService()
    const first = await service.getArtifactForContract(DEFAULT_CONTRACTS.paylinkDirect)
    const again = await buildService().getArtifactForContract(DEFAULT_CONTRACTS.paylinkDirect)
    expect(again).toBe(first)
  })

  it("have their class hashed once however often a read resolves it", async () => {
    const service = buildService()
    const bundled = await service.getArtifactForContract(DEFAULT_CONTRACTS.paylinkDirect)
    const classId = (await getContractClassFromArtifact(bundled)).id.toString()
    h.classHashes = 0
    for (let i = 0; i < 3; i++) {
      expect(await service.getArtifactForClass(classId, DEFAULT_CONTRACTS.paylinkDirect)).toBe(
        bundled,
      )
    }
    expect(await service.getKnownClassIds(DEFAULT_CONTRACTS.paylinkDirect)).toContain(classId)
    expect(h.classHashes).toBe(1)
  })
})

it("resolves an unnamed reviewed class and preserves the named bundled path", async () => {
  const bundledService = buildService()
  const artifact = await bundledService.getArtifactForContract(DEFAULT_CONTRACTS.paylinkDirect)
  const classId = (await getContractClassFromArtifact(artifact)).id.toString()
  const resolveClassArtifact = vi.fn(async () => artifact)
  const service = new ContractService(
    new NodeContractServiceStorage(Network.TESTNET),
    undefined as never,
    undefined as never,
    Network.TESTNET,
    {
      source: "local-ledger",
      oxideEnvProfile: null,
      fetchFunction: explodingFetch,
      resolveClassArtifact,
    },
  )
  expect(await service.getArtifactForClass(classId, DEFAULT_CONTRACTS.paylinkDirect)).toBe(artifact)
  expect(resolveClassArtifact).not.toHaveBeenCalled()
  expect(await service.getArtifactForClass(classId)).toBe(artifact)
  expect(resolveClassArtifact).toHaveBeenCalledWith(classId)
})
it("checks an unnamed resolver's returned class before registration", async () => {
  const artifact = await buildService().getArtifactForContract(DEFAULT_CONTRACTS.paylinkDirect)
  const resolver = async (): Promise<ContractArtifact> => artifact
  const service = new ContractService(undefined, undefined, undefined, Network.TESTNET, {
    source: "local-ledger",
    oxideEnvProfile: null,
    resolveClassArtifact: resolver,
  })
  await expect(service.getArtifactForClass("0x" + "00".repeat(32))).rejects.toThrow()
})
