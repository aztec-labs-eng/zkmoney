import { decodeFunctionData, encodeFunctionResult, erc20Abi, type Address, type Hex } from "viem"
import { vi } from "vitest"
import { SIPAFactoryAbi } from "@oxide/l1-contracts"
import { Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { createChainFacts } from "../../src/oxide/chainFacts"
import { createChainReads } from "../../src/oxide/chainReads"
import type { SipaRailPage } from "../../src/oxide/sipaRail"
import { chainDeps, chainReadsDeps } from "./chainFactsDeps"

/** The sandbox L1 the rail's fakes live on. */
export const RAIL_CONFIG = { l1ChainId: 31337, network: Network.SANDBOX }

/** A page read that answers `value`. */
export const answered = <T>(value: T) =>
  chainDeps().query<[], T>("answered", { load: async () => value })()

/** What a fake publish rejects with while its broadcast waits for the registration. */
export const registrationPending = () => new Error("registration pending")

/** The rail's page with `tuple` pinned, reading its L1 through the test's `fetch`. */
export function railPage(tuple: OxideEnvTuple): SipaRailPage {
  const deps = chainReadsDeps()
  const facts = createChainFacts(
    {
      network: RAIL_CONFIG.network,
      oxideProfile: { manifestUrl: "https://oxide.test/manifest.json", portal: tuple.portal },
    },
    deps,
    { tuple },
  )
  return {
    config: RAIL_CONFIG,
    chain: { ...facts, ...createChainReads({}, deps, facts) },
    client: deps.client,
  }
}

/** An L1 whose `factory` names `implementation` and predicts `predicted` for every SIPA. */
export function fakeL1(factory: Address, implementation: Address, predicted: Address) {
  const answer = ({ to, data }: { to: Address; data: Hex }): Hex => {
    if (to.toLowerCase() === factory) {
      const { functionName } = decodeFunctionData({ abi: SIPAFactoryAbi, data })
      const result = functionName === "implementationFor" ? implementation : predicted
      return encodeFunctionResult({ abi: SIPAFactoryAbi, functionName, result } as never)
    }
    const { functionName } = decodeFunctionData({ abi: erc20Abi, data })
    const result = functionName === "symbol" ? "DAI" : 18
    return encodeFunctionResult({ abi: erc20Abi, functionName, result } as never)
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as
        | { id: number; params: [{ to: Address; data: Hex }] }
        | { id: number; params: [{ to: Address; data: Hex }] }[]
      const reply = (r: { id: number; params: [{ to: Address; data: Hex }] }) => ({
        jsonrpc: "2.0",
        id: r.id,
        result: answer(r.params[0]),
      })
      return new Response(JSON.stringify(Array.isArray(body) ? body.map(reply) : reply(body)))
    }),
  )
}
