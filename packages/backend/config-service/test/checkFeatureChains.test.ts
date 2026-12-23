/** The live checks of what features name on chains, over a mock feature. */
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { defineFeature, type FeaturesDocument } from "@obsidion/config-client"
import { type ChainReader, checkFeatureChains } from "../src/checkFeatureChains.ts"
import type { ProfileTarget } from "../src/features.ts"

const MOCK_CHAIN_ID = 1001
const MOCK_L1_CONTRACT = `0x${"a1".repeat(20)}`
const MOCK_CONTRACT = `0x${"a2".repeat(20)}`
const MOCK_TOKEN = `0x${"a3".repeat(20)}`

const mockFeature = defineFeature({
  id: "mockFeature",
  schema: z.strictObject({ label: z.string() }),
  onChain: () => ({
    l1Contracts: [{ path: ["mockL1"], address: MOCK_L1_CONTRACT }],
    chains: [
      {
        path: ["mockChain"],
        chainId: MOCK_CHAIN_ID,
        rpcUrl: "https://rpc.mock.example",
        contracts: [{ path: ["mockChain", "contract"], address: MOCK_CONTRACT }],
        tokens: [
          { path: ["mockChain", "in"], address: MOCK_TOKEN, symbol: "MOCK" },
          { path: ["mockChain", "out"], address: MOCK_TOKEN, symbol: "MOCK" },
        ],
      },
    ],
  }),
})
const REGISTRY = [mockFeature] as const

describe("checkFeatureChains", () => {
  const document = {
    schemaVersion: "1",
    profileId: "mock-v1",
    network: "testnet",
    features: { mockFeature: { label: "mock", oxide: {} } },
  } as FeaturesDocument<typeof REGISTRY>
  const target = { version: { l1RpcUrl: "https://l1.mock.example" } } as ProfileTarget

  type Chain = Partial<{
    chainId: number
    code: string
    l1Code: string
    symbol: string
    down: boolean
    noBatch: boolean
  }>
  const readerFor =
    (chain: Chain) =>
    (rpcUrl: string): ChainReader => {
      const l1 = rpcUrl === target.version.l1RpcUrl
      return {
        getChainId: async () => {
          if (chain.down) throw new Error("fetch failed")
          return chain.chainId ?? MOCK_CHAIN_ID
        },
        getBlockNumber: async () => {
          if (chain.noBatch) throw new Error("batch requests are not supported")
          return 1n
        },
        getCode: async () => (l1 ? chain.l1Code : chain.code) ?? "0x60",
        readContract: async () => chain.symbol ?? "MOCK",
      }
    }

  it.each<[string, Chain, string[], string[]]>([
    ["a live chain", {}, [], []],
    ["an RPC on another chain", { chainId: 1002 }, ["mockChain.rpcUrl: reports chain 1002"], []],
    [
      "an RPC that does not answer",
      { down: true },
      ["mockChain.rpcUrl: https://rpc.mock.example does not answer"],
      [],
    ],
    [
      "an RPC that refuses a batch",
      { noBatch: true },
      ["mockChain.rpcUrl: https://rpc.mock.example does not answer a batch of reads"],
      [],
    ],
    ["no code on the L1", { l1Code: "0x" }, ["features.mockFeature.mockL1: no contract"], []],
    [
      "no code on the chain, once per token address",
      { code: "0x" },
      ["mockChain.contract: no contract", "mockChain.in: no contract"],
      [],
    ],
    ["a token with another symbol", { symbol: "MOCK2" }, [], ["reports symbol MOCK2, not MOCK"]],
  ])("reports %s", async (_, chain, errors, warnings) => {
    const result = await checkFeatureChains(document, target, readerFor(chain), REGISTRY)
    expect(result.errors).toHaveLength(errors.length)
    errors.forEach((e, i) => expect(result.errors[i]).toContain(e))
    expect(result.warnings).toHaveLength(warnings.length)
    warnings.forEach((w, i) => expect(result.warnings[i]).toContain(w))
  })

  it("reads nothing for a feature the document does not carry", async () => {
    const empty = { ...document, features: {} }
    const result = await checkFeatureChains(empty, target, readerFor({ code: "0x" }), REGISTRY)
    expect(result).toEqual({ errors: [], warnings: [] })
  })
})
