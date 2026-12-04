import { vi } from "vitest"
import { decodeFunctionData, encodeFunctionResult, erc20Abi, type Address, type Hex } from "viem"
import { DepositSIPAFactoryAbi } from "@obsidion/l1-contracts/artifacts.js"

/**
 * An L1 behind `fetch` whose SIPA factories at `factories` name `implementation` and predict
 * `predicted` for every SIPA, and whose every other contract is an 18-decimal DAI. The test
 * unstubs the globals.
 */
export function fakeSipaFactoryL1(
  factories: readonly Address[],
  implementation: Address,
  predicted: Address,
) {
  const isFactory = (to: Address) => factories.some((f) => f.toLowerCase() === to.toLowerCase())
  const answer = ({ to, data }: { to: Address; data: Hex }): Hex => {
    if (isFactory(to)) {
      const { functionName } = decodeFunctionData({ abi: DepositSIPAFactoryAbi, data })
      const result = functionName === "IMPLEMENTATION" ? implementation : predicted
      return encodeFunctionResult({ abi: DepositSIPAFactoryAbi, functionName, result } as never)
    }
    const { functionName } = decodeFunctionData({ abi: erc20Abi, data })
    const result = functionName === "symbol" ? "DAI" : 18
    return encodeFunctionResult({ abi: erc20Abi, functionName, result } as never)
  }
  type Call = { id: number; params: [{ to: Address; data: Hex }] }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Call | Call[]
      const reply = (r: Call) => ({ jsonrpc: "2.0", id: r.id, result: answer(r.params[0]) })
      return new Response(JSON.stringify(Array.isArray(body) ? body.map(reply) : reply(body)))
    }),
  )
}
