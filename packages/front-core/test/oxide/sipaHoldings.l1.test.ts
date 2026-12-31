// @vitest-environment node
/**
 * The scan's balance read on a real EVM. The compact read is held to the Multicall3 read it stands
 * in for: over every address two deployments' resolvers could have handed out, both find the same
 * balances and the same failed reads. An RPC that refuses or drops the compact read loses none.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { secp256k1 } from "@noble/curves/secp256k1"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { deployMulticall3 } from "@aztec-labs/ethereum/contracts"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createLogger } from "@aztec-labs/foundation/log"
import { startL1Sim, type StartedL1Sim } from "@obsidion/l1-sim"
import { MintableTokenAbi, MintableTokenBytecode } from "@obsidion/l1-contracts/artifacts.js"
import { deployContract } from "@obsidion/l1-contracts/deploy/index.js"
import { readSipaHoldings, readSipaHoldingsAtHead } from "@obsidion/sdk"
import {
  createPublicClient,
  createWalletClient,
  http,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { l1PublicClient, l1Transport } from "../../src/engine/page/pageChain"
import {
  createResolverWindow,
  RESOLVER_SLOTS,
  type ResolverDeployment,
} from "../../src/oxide/resolverPayments"
import { readHoldings } from "../../src/oxide/sipaHoldings"

const deployer = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
)
/** The marker a route that sweeps ETH lists it by: no code, so its balance never reads. */
const ETH_MARKER = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" as Address
/** Tokens whose `balanceOf` answers in ways an ERC-20's does not. */
const REVERTS = "0x00000000000000000000000000000000000000b1" as Address
const SHORT = "0x00000000000000000000000000000000000000b2" as Address
const PICKY = "0x00000000000000000000000000000000000000b3" as Address
const EVERYONE = "0x00000000000000000000000000000000000000b4" as Address
const CODE: Record<Address, Hex> = {
  [REVERTS]: "0x60006000fd",
  // 31 bytes of zero.
  [SHORT]: "0x601f6000f3",
  // 7 to a holder that ends in three zero bits, a revert to the rest.
  [PICKY]: "0x600435600716601357600760005260206000f35b60006000fd",
  // 5 to every holder, and a second word.
  [EVERYONE]: "0x600560005260406000f3",
}

let l1: StartedL1Sim
let client: PublicClient
let wallet: WalletClient
let dai: Address
let usdc: Address
/** Every address of both deployments' windows. */
let window: Address[]

const resolver = secp256k1.ProjectivePoint.BASE.multiply(0x0a0b0c0dn).toAffine()
const deployment = (n: number, protocol: "account" | "factory"): ResolverDeployment => ({
  portal: `0x${n.toString(16).padStart(40, "1")}`,
  sipaFactory: `0x${n.toString(16).padStart(40, "2")}`,
  protocol,
  forwardingTable: `0x${n.toString(16).padStart(40, "3")}`,
  implementation: `0x${n.toString(16).padStart(40, "4")}`,
  rollupVersion: 7n,
  resolverPublicKey: { x: resolver.x, y: resolver.y },
  recoveryAccount: deployer.address,
  accountFactory: `0x${n.toString(16).padStart(40, "5")}`,
  tokens: [],
})

/** The body of each request the page's L1 client sends from now on. */
function sent(): string[] {
  const bodies: string[] = []
  const send = globalThis.fetch
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    bodies.push(init.body as string)
    return send(url, init)
  })
  return bodies
}

const throughMulticall = (sipas: readonly Address[], tokens: readonly Address[]) =>
  readSipaHoldingsAtHead(
    client,
    sipas.map((sipa) => ({ sipa, tokens })),
  )

type RpcCall = { id: number; params: [{ to?: Address; data?: Hex }] }
/** One item of a JSON-RPC answer, or the HTTP response that stands for the whole request. */
type Refusal = { error: { code: number; message: string } } | { result: Hex } | Response

const compact = ({ params }: RpcCall) => !!params[0]?.data && !params[0].to
/** Whether `call` reads `sipa`, in either read. */
const reads = ({ params }: RpcCall, sipa: Address) =>
  !!params[0]?.data?.includes(sipa.slice(2).toLowerCase())

/** An answer that never comes: it ends when the client gives up. */
const silence = (signal: AbortSignal) =>
  new Promise<Response>((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason)),
  )

/**
 * From now on the RPC answers a call with what `refuse` gives for it, and the chain answers the
 * rest. A throw from `refuse` drops the connection, and `silence` leaves the request open. Returns
 * the size of each request it was sent.
 */
function refusing(refuse: (call: RpcCall) => Refusal | typeof silence | undefined): number[] {
  const bytes: number[] = []
  const send = globalThis.fetch
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = init.body as string
    bytes.push(body.length)
    const refused: object[] = []
    const kept: RpcCall[] = []
    for (const call of JSON.parse(body) as RpcCall[]) {
      const refusal = refuse(call)
      if (refusal === silence) return silence(init.signal!)
      if (refusal instanceof Response) return refusal
      if (refusal) refused.push({ jsonrpc: "2.0", id: call.id, ...refusal })
      else kept.push(call)
    }
    const answers: unknown[] = kept.length
      ? await (await send(url, { ...init, body: JSON.stringify(kept) })).json()
      : []
    return Response.json([...answers, ...refused])
  })
  return bytes
}

/** The page's client, without the retries and the wait that would slow a read with no answer. */
const impatient = (timeout?: number) =>
  createPublicClient({
    chain: foundry,
    transport: (options) =>
      l1Transport({ l1RpcUrl: l1.rpcUrl })({ ...options, retryCount: 0, timeout }),
  }) as PublicClient

/** What a browser throws when a request fails, or when its answer lacks CORS headers. */
const dropped = () => new TypeError("Failed to fetch")

/** The bytes a request may take before it is one of Multicall3's. */
const COMPACT_BYTES = 170_000

beforeAll(async () => {
  l1 = await startL1Sim({ hardfork: "osaka" })
  client = l1PublicClient({ l1Chain: foundry, l1RpcUrl: l1.rpcUrl })
  wallet = createWalletClient({ account: deployer, chain: foundry, transport: http(l1.rpcUrl) })
  await deployMulticall3(
    createExtendedL1Client([l1.rpcUrl], deployer, foundry),
    createLogger("sipa-holdings"),
  )
  const token = (name: string, decimals: number) =>
    deployContract(wallet, client, MintableTokenAbi, MintableTokenBytecode, [name, name, decimals])
  dai = await token("DAI", 18)
  usdc = await token("USDC", 6)
  for (const [address, code] of Object.entries(CODE)) await l1.chain.setCode(address as Hex, code)

  const candidates = await createResolverWindow(RESOLVER_SLOTS)(
    { stealthScalar: 7n, selfSipaKey: new Fr(9n), recipient: AztecAddress.fromBigIntUnsafe(11n) },
    [deployment(1, "account"), deployment(2, "factory")],
    [],
    Date.UTC(2026, 11, 29),
  )
  window = candidates.map((c) => c.sipaAddress)

  const mint = async (address: Address, to: Address, amount: bigint) =>
    client.waitForTransactionReceipt({
      hash: await wallet.writeContract({
        account: deployer,
        chain: foundry,
        address,
        abi: MintableTokenAbi,
        functionName: "mint",
        args: [to, amount],
      }),
    })
  // Both ends of each deployment's window, and both sides of where the first test's calls split.
  const half = window.length / 2
  const paid = [0, 1, 570, 571, 572, half - 1, half, half + 700, window.length - 1]
  for (const [i, at] of paid.entries()) {
    if (i % 3 !== 1) await mint(dai, window[at]!, 10n ** 18n + BigInt(i))
    if (i % 3 !== 0) await mint(usdc, window[at]!, BigInt(i + 1))
    if (i % 2 === 0) await l1.chain.setBalance(window[at]!, BigInt(i) + 3n)
  }
}, 300_000)

afterAll(() => l1?.stop())
afterEach(() => vi.unstubAllGlobals())

describe("readSipaHoldings", () => {
  it("finds what the Multicall3 read finds, in one request that carries each address once", async () => {
    const tokens = [dai, REVERTS, usdc, SHORT, PICKY, ETH_MARKER]
    const expected = await throughMulticall(window, tokens)
    const bodies = sent()

    const read = await readSipaHoldings(client, window, tokens)

    expect(read).toEqual(expected)
    // The comparison is over money and failures, not over nothing.
    const holding = [...read.balances.values()].filter((of) => (of.get(dai) ?? 0n) > 0n)
    expect(holding).toHaveLength(6)
    expect(read.balances.get(window[0]!.toLowerCase())!.has(REVERTS)).toBe(false)

    expect(window).toHaveLength(2 * 24 * 60)
    expect(bodies).toHaveLength(1)
    for (const address of window)
      expect(bodies[0]!.split(address.slice(2).toLowerCase())).toHaveLength(2)
    expect(bodies[0]!.length).toBeLessThan(COMPACT_BYTES)
  })

  it("keeps each call within an EVM's limit on creation code", async () => {
    const bodies = sent()

    // With no token to read, only the size of the call bounds its addresses.
    await readSipaHoldings(client, window, [])

    const calls = JSON.parse(bodies[0]!) as { params: [{ data: Hex }] }[]
    for (const { params } of calls)
      expect(params[0].data.length / 2 - 1).toBeLessThanOrEqual(49_152)
  })
})

describe("readHoldings", () => {
  it.each<[string, () => Refusal | typeof silence]>([
    ["stops it for gas", () => ({ error: { code: -32000, message: "out of gas" } })],
    ["wants a recipient", () => ({ error: { code: -32602, message: "missing field `to`" } })],
    ["answers nothing", () => ({ result: "0x" })],
    ["refuses the whole request", () => new Response("forbidden", { status: 403 })],
    ["answers with a web page", () => new Response("<html></html>")],
    [
      "drops the connection",
      () => {
        throw dropped()
      },
    ],
    ["never answers it", () => silence],
  ])("finds every balance when the RPC %s", async (_, refusal) => {
    const tokens = [dai, usdc, PICKY]
    // Two calls: 4 balances an address, 1,000 addresses a call.
    const sipas = window.slice(0, 1_001)
    const expected = await throughMulticall(sipas, tokens)
    refusing((call) => (compact(call) ? refusal() : undefined))

    const read = await readHoldings(impatient(2_000), sipas, tokens)

    expect(read).toEqual(expected)
    expect(read.balances.get(sipas[0]!.toLowerCase())!.get(dai)).toBe(10n ** 18n)
  })

  it("reads again only the addresses of the call that failed", async () => {
    const tokens = [dai, usdc]
    const expected = await throughMulticall(window, tokens)
    const [first, last] = [window[0]!, window.at(-1)!]
    const again = new Set<Address>()
    refusing((call) => {
      if (compact(call))
        return reads(call, first) ? { error: { code: -32000, message: "out of gas" } } : undefined
      for (const sipa of [first, last]) if (reads(call, sipa)) again.add(sipa)
      return undefined
    })

    const read = await readHoldings(client, window, tokens)

    expect(read).toEqual(expected)
    expect(again).toEqual(new Set([first]))
  })

  it("finds every balance when they outgrow what a call returns", async () => {
    const sipas = window.slice(0, 1_500)
    const expected = await throughMulticall(sipas, [EVERYONE])

    const read = await readHoldings(client, sipas, [EVERYONE])

    expect(read).toEqual(expected)
    expect(read.balances.get(sipas[1_499]!.toLowerCase())!.get(EVERYONE)).toBe(5n)
  })

  it("keeps what each read answered, and leaves out the addresses neither did", async () => {
    const tokens = [dai, usdc]
    const { balances } = await throughMulticall(window, tokens)
    // In the first compact call and the second Multicall3 one.
    const lost = window[400]!
    refusing((call) => {
      if (!reads(call, lost)) return undefined
      if (compact(call)) return { error: { code: -32000, message: "out of gas" } }
      throw dropped()
    })

    const read = await readHoldings(impatient(), window, tokens)

    expect(read.balances.has(lost.toLowerCase())).toBe(false)
    for (const paid of [window[0]!, window.at(-1)!])
      expect(read.balances.get(paid.toLowerCase())!.get(dai)).toBeGreaterThan(0n)
    for (const [sipa, held] of read.balances) expect(held).toEqual(balances.get(sipa))
  })

  describe("on an RPC that takes one Multicall3 call a pass", () => {
    const tokens = () => [dai, usdc]

    /** What each of `count` passes in a row finds, over `lists` by turns. */
    async function passes(lists: Address[][], count: number) {
      let taken = 0
      refusing((call) => {
        if (compact(call) || ++taken > 1) throw dropped()
        return undefined
      })
      const found: Map<string, Map<string, bigint>>[] = []
      for (let pass = 0; pass < count; pass++) {
        taken = 0
        const sipas = lists[pass % lists.length]!
        found.push((await readHoldings(impatient(), sipas, tokens(), pass)).balances)
      }
      return found
    }

    it.each<[string, number, () => Address[][]]>([
      ["the same list each pass", 20, () => [window]],
      // Four calls each, so a start that moved one call a pass would skip half of either list.
      ["two lists by turns", 25, () => [window.slice(0, 1_300), window.slice(-1_300)]],
    ])("gets to every address of %s within %i passes", async (_, count, listsOf) => {
      const lists = listsOf()
      const { balances } = await throughMulticall(lists.flat(), tokens())

      const found = await passes(lists, count)

      expect(new Map(found.flatMap((read) => [...read]))).toEqual(balances)
    })

    it("reads the first address on a pass in three, and any two neighbors in one pass", async () => {
      // Four calls. The second and third addresses here fall on two sides of where the first ends.
      const sipas = window.slice(0, 1_300)
      const [first, last, next] = [0, 332, 333].map((at) => sipas[at]!.toLowerCase())

      const found = await passes([sipas], 9)

      for (let i = 0; i + 3 <= found.length; i++)
        expect(found.slice(i, i + 3).some((read) => read.has(first!))).toBe(true)
      expect(found.some((read) => read.has(last!) && read.has(next!))).toBe(true)
    })
  })

  it.each<[string, (signal: AbortSignal) => Promise<Response>]>([
    ["drops every connection", () => Promise.reject(dropped())],
    ["never answers", silence],
    ["refuses every request", async () => new Response("busy", { status: 503 })],
  ])("sends one large request, not all, to an RPC that %s", async (_, answer) => {
    const large: number[] = []
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      const size = (init.body as string).length
      if (size > COMPACT_BYTES) large.push(size)
      return answer(init.signal!)
    })

    const read = await readHoldings(impatient(100), window, [dai, usdc])

    expect(read).toEqual({ timestamp: undefined, balances: new Map() })
    expect(large).toHaveLength(1)
    expect(large[0]).toBeLessThan(500_000)
  })
})
