// @vitest-environment node
/**
 * The page's L1 transport sends every call of a tick as one JSON-RPC batch. publicnode, the
 * production L1 RPC, refuses a body over 1,000,000 bytes, so a batch over `L1_REQUEST_BODY_LIMIT`
 * leaves as several requests within it, each call answered with its own result. A smaller batch
 * still leaves as one request, and a request the node refuses fails the whole batch.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  multicall3Abi,
  toFunctionSelector,
  zeroAddress,
  type Address,
  type Hex,
} from "viem"
import { mainnet } from "viem/chains"
import { MULTICALL3_ADDRESS, readSipaHoldingsAtHead } from "@obsidion/sdk"
import { L1_REQUEST_BODY_LIMIT, l1PublicClient } from "../../../src/engine/page/pageChain"

const PUBLICNODE_BODY_CAP = 1_000_000
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f" as Address
const TARGET = "0x00000000000000000000000000000000000000c0" as Address
const GET_ETH_BALANCE = toFunctionSelector("getEthBalance(address)")
const uint = (value: bigint) => encodeAbiParameters([{ type: "uint256" }], [value])

type Call = { id: number; method: string; params: [{ to: string; data: Hex }] }

/**
 * What publicnode answers an eth_call: each read of a Multicall3 call its own value, and any other
 * call its own calldata. A balance read answers its address as a number, twice that for ETH, and
 * the timestamp read answers 7.
 */
function answer({ id, params }: Call) {
  const { to, data } = params[0]
  if (to.toLowerCase() !== MULTICALL3_ADDRESS.toLowerCase())
    return { jsonrpc: "2.0", id, result: data }
  const { args } = decodeFunctionData({ abi: multicall3Abi, data }) as unknown as {
    args: [readonly { callData: Hex }[]]
  }
  const reads = args[0].map(({ callData }) => {
    const address = callData.length === 74 ? BigInt(`0x${callData.slice(34)}`) : undefined
    const value =
      address === undefined ? 7n : callData.startsWith(GET_ETH_BALANCE) ? 2n * address : address
    return { success: true, returnData: uint(value) }
  })
  const result = encodeFunctionResult({
    abi: multicall3Abi,
    functionName: "aggregate3",
    result: reads,
  })
  return { jsonrpc: "2.0", id, result }
}

/** What publicnode answers a body over its cap. */
const bodyTooLarge = () =>
  new Response('{"jsonrpc":"2.0","id":-1,"error":"Request body size limit reached."}', {
    status: 503,
  })

/**
 * publicnode: it refuses a body over its cap with `bodyTooLarge`. From the first body that holds
 * `marker` on, it answers every body with `refuse`, so a retry that batches the calls apart is
 * refused too. Returns the size of each body it was sent.
 */
function publicnode(refusal?: { marker: string; refuse: () => Response }) {
  const bodies: number[] = []
  let refusing = false
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const text = init.body as string
    const bytes = Buffer.byteLength(text)
    bodies.push(bytes)
    if (bytes > PUBLICNODE_BODY_CAP) return bodyTooLarge()
    if (refusal && (refusing || text.includes(refusal.marker))) {
      refusing = true
      return refusal.refuse()
    }
    const body = JSON.parse(text) as Call | Call[]
    return Response.json(Array.isArray(body) ? body.map(answer) : answer(body))
  })
  return bodies
}

const client = () =>
  l1PublicClient({ l1Chain: mainnet, l1RpcUrl: "https://ethereum-rpc.publicnode.test" })

/** Calldata for `count` calls, each `bytes` long and starting with its own index. */
const calldata = (count: number, bytes: number) =>
  Array.from(
    { length: count },
    (_, i) => `0x${i.toString(16).padStart(8, "0")}${"ab".repeat(bytes - 4)}` as Hex,
  )

afterEach(() => vi.unstubAllGlobals())

describe("l1Transport", () => {
  it.each([
    [700, "one request", 1],
    [1400, "three requests", 3],
  ])(
    "reads a pass over %i addresses as %s within the limit, each with its own balances",
    async (count, _, requests) => {
      const bodies = publicnode()
      const addresses = Array.from(
        { length: count },
        (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}` as Address,
      )

      const { balances } = await readSipaHoldingsAtHead(
        client(),
        addresses.map((sipa) => ({ sipa, tokens: [DAI] })),
      )

      for (const sipa of addresses)
        expect(balances.get(sipa)).toEqual(
          new Map([
            [DAI, BigInt(sipa)],
            [zeroAddress, 2n * BigInt(sipa)],
          ]),
        )
      expect(bodies).toHaveLength(requests)
      for (const bytes of bodies) expect(bytes).toBeLessThanOrEqual(L1_REQUEST_BODY_LIMIT)
    },
  )

  it("packs small calls into requests within the limit, each answered with its own result", async () => {
    const bodies = publicnode()
    const data = calldata(1000, 600)

    const results = await Promise.all(data.map((call) => client().call({ to: TARGET, data: call })))

    expect(results.map((result) => result.data)).toEqual(data)
    expect(bodies).toHaveLength(2)
    for (const bytes of bodies) expect(bytes).toBeLessThanOrEqual(L1_REQUEST_BODY_LIMIT)
  })

  it.each([
    ["a 503", bodyTooLarge],
    [
      "one error instead of a batch",
      () =>
        Response.json({ jsonrpc: "2.0", id: null, error: { code: -32005, message: "limited" } }),
    ],
  ])(
    "fails every call of the batch when the node answers one request with %s",
    async (_, refuse) => {
      const data = calldata(3, 300_000)
      publicnode({ marker: data[2]!.slice(2, 10), refuse })

      const results = await Promise.allSettled(
        data.map((call) => client().call({ to: TARGET, data: call })),
      )

      expect(results.map((result) => result.status)).toEqual(["rejected", "rejected", "rejected"])
    },
  )
})
