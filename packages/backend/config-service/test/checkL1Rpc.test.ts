import { describe, expect, it, vi } from "vitest"
import { assertProfileL1RpcSimulates } from "../src/checkL1Rpc.ts"
import { stagingDoc } from "./helpers.ts"

const answer = (body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body))) as unknown as typeof fetch

function mainnetDoc() {
  const doc = stagingDoc()
  doc.network = "mainnet"
  doc.versions[doc.current].l1RpcUrl = "https://rpc.example/v3/key"
  return doc
}

describe("assertProfileL1RpcSimulates", () => {
  it("passes a mainnet profile whose current L1 RPC simulates", async () => {
    const fetchImpl = answer({ jsonrpc: "2.0", id: 1, result: [{ calls: [] }] })
    await assertProfileL1RpcSimulates(mainnetDoc(), fetchImpl)
    expect(vi.mocked(fetchImpl).mock.calls[0]![0]).toBe("https://rpc.example/v3/key")
  })

  it("fails a mainnet profile whose current L1 RPC lacks eth_simulateV1", async () => {
    const fetchImpl = answer({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "nope" } })
    await expect(assertProfileL1RpcSimulates(mainnetDoc(), fetchImpl)).rejects.toThrow(
      /rpc\.example does not serve eth_simulateV1/,
    )
  })

  it("does not probe a profile off mainnet", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch
    await assertProfileL1RpcSimulates(stagingDoc(), fetchImpl)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
