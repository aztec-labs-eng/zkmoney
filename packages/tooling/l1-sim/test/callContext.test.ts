// l1-sim runs an eth_call in its block's own context, as geth and anvil do: a contract that reads block.timestamp
// at `latest` sees the latest block's time, so a price feed stamped now is not in the future.
import { describe, expect, it } from "vitest"
import { L1Chain, createL1Provider } from "../src/index.js"

const ALICE = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
// Returns TIMESTAMP and NUMBER: TIMESTAMP PUSH0 MSTORE NUMBER PUSH1 32 MSTORE PUSH1 64 PUSH0 RETURN, behind init code
// that deploys it.
const DEPLOY = "0x6a425f524360205260405ff35f52600b6015f3"

describe("l1-sim call context", async () => {
  const provider = createL1Provider(await L1Chain.create({ hardfork: "osaka" }))
  const request = <T>(method: string, params: unknown[]) =>
    provider.request({ method, params } as never) as Promise<T>
  const hash = await request<string>("eth_sendTransaction", [{ from: ALICE, data: DEPLOY }])
  const { contractAddress } = await request<{ contractAddress: string }>(
    "eth_getTransactionReceipt",
    [hash],
  )

  it("reads the latest block's timestamp and number at latest", async () => {
    const latest = await request<{ timestamp: string; number: string }>("eth_getBlockByNumber", [
      "latest",
      false,
    ])
    const out = await request<string>("eth_call", [{ to: contractAddress }, "latest"])
    expect(BigInt(out.slice(0, 66))).toBe(BigInt(latest.timestamp))
    expect(BigInt(`0x${out.slice(66)}`)).toBe(BigInt(latest.number))
  })
})
