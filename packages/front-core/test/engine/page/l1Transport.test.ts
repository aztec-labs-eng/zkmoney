// @vitest-environment node
/**
 * The page's L1 transport sends every call of a tick as one JSON-RPC batch. publicnode, the
 * production L1 RPC, refuses a body over 1,000,000 bytes, so a deposit pass over many addresses
 * leaves as requests within `L1_REQUEST_BODY_LIMIT`, and a smaller pass still leaves as one.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  multicall3Abi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem"
import { mainnet } from "viem/chains"
import { readSipaHoldingsAtHead } from "@obsidion/sdk"
import { L1_REQUEST_BODY_LIMIT, l1PublicClient } from "../../../src/engine/page/pageChain"

const PUBLICNODE_BODY_CAP = 1_000_000
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f" as Address
const SEVEN = encodeAbiParameters([{ type: "uint256" }], [7n])

type Call = { id: number; method: string; params: [{ to: string; data: Hex }] }

/**
 * publicnode: it refuses a body over its cap, and a body that names `refuse`, and answers every
 * read of a Multicall3 call with 7. Returns the size of each body it was sent.
 */
function publicnode(refuse?: Address) {
  const bodies: number[] = []
  const answer = ({ id, params }: Call) => {
    const { args } = decodeFunctionData({
      abi: multicall3Abi,
      data: params[0].data,
    }) as unknown as {
      args: [readonly unknown[]]
    }
    const result = encodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      result: args[0].map(() => ({ success: true, returnData: SEVEN })),
    })
    return { jsonrpc: "2.0", id, result }
  }
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const text = init.body as string
    const bytes = Buffer.byteLength(text)
    bodies.push(bytes)
    if (bytes > PUBLICNODE_BODY_CAP || (refuse && text.includes(refuse.slice(2))))
      return new Response('{"jsonrpc":"2.0","id":-1,"error":"Request body size limit reached."}', {
        status: 503,
      })
    const body = JSON.parse(text) as Call | Call[]
    return Response.json(Array.isArray(body) ? body.map(answer) : answer(body))
  })
  return bodies
}

const sipas = (count: number) =>
  Array.from({ length: count }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}` as Address)

/** One deposit pass's balance read: DAI and ETH at each address, in Multicall3 chunks. */
const readPass = (addresses: readonly Address[]) =>
  readSipaHoldingsAtHead(
    l1PublicClient({ l1Chain: mainnet, l1RpcUrl: "https://ethereum-rpc.publicnode.test" }),
    addresses.map((sipa) => ({ sipa, tokens: [DAI] })),
  )

afterEach(() => vi.unstubAllGlobals())

describe("l1Transport", () => {
  it("reads a pass over publicnode's cap through requests within the limit", async () => {
    const bodies = publicnode()
    const addresses = sipas(1400)

    const { balances } = await readPass(addresses)

    for (const sipa of addresses)
      expect(balances.get(sipa)).toEqual(
        new Map([
          [DAI, 7n],
          [zeroAddress, 7n],
        ]),
      )
    expect(bodies.length).toBeGreaterThan(1)
    for (const bytes of bodies) expect(bytes).toBeLessThanOrEqual(L1_REQUEST_BODY_LIMIT)
  })

  it("sends a pass within the limit as one request", async () => {
    const bodies = publicnode()

    await readPass(sipas(700))

    expect(bodies).toHaveLength(1)
  })

  it("fails the whole read when the node refuses one of its requests", async () => {
    const addresses = sipas(1400)
    publicnode(addresses[1399])

    await expect(readPass(addresses)).rejects.toThrow()
  })
})
