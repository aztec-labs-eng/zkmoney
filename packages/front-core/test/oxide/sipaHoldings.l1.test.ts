// @vitest-environment node
/**
 * The scan's compact balance read on a real EVM, held to the Multicall3 read it stands in for: over
 * every address two deployments' resolvers could have handed out, both find the same balances and
 * the same failed reads, and an RPC that refuses the compact read loses none of them.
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
import { decodeHoldingsRead, encodeHoldingsRead } from "@obsidion/l1-contracts/holdings_reader.js"
import { readSipaHoldings, readSipaHoldingsAtHead } from "@obsidion/sdk"
import {
  createPublicClient,
  createWalletClient,
  http,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { l1PublicClient } from "../../src/engine/page/pageChain"
import {
  createResolverWindow,
  RESOLVER_SLOTS,
  type ResolverDeployment,
} from "../../src/oxide/resolverPayments"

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

/**
 * From now on the RPC answers a call with what `refuse` gives for it, and the chain answers the
 * rest. A throw from `refuse` drops the connection. Returns the size of each request it was sent.
 */
function refusing(refuse: (call: RpcCall) => Refusal | undefined): number[] {
  const bytes: number[] = []
  const send = globalThis.fetch
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = init.body as string
    bytes.push(body.length)
    const refused: object[] = []
    const kept: RpcCall[] = []
    for (const call of JSON.parse(body) as RpcCall[]) {
      const refusal = refuse(call)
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

describe("readSipaHoldings on a real EVM", () => {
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
    expect(bodies[0]!.length).toBeLessThan(170_000)
  })

  it.each<[string, () => Refusal]>([
    ["stops it for gas", () => ({ error: { code: -32000, message: "out of gas" } })],
    ["wants a recipient", () => ({ error: { code: -32602, message: "missing field `to`" } })],
    ["answers nothing", () => ({ result: "0x" })],
    ["answers one word", () => ({ result: `0x${"5".padStart(64, "0")}` })],
    ["refuses the whole request", () => new Response("forbidden", { status: 403 })],
    ["answers with a web page", () => new Response("<html></html>")],
  ])("finds every balance through Multicall3 when the RPC %s", async (_, refusal) => {
    const tokens = [dai, usdc, PICKY]
    // Two calls: 4 balances an address, 1,000 addresses a call.
    const sipas = window.slice(0, 1_001)
    const expected = await throughMulticall(sipas, tokens)
    refusing((call) => (compact(call) ? refusal() : undefined))

    const read = await readSipaHoldings(client, sipas, tokens)

    expect(read).toEqual(expected)
    expect(read.balances.get(sipas[0]!.toLowerCase())!.get(dai)).toBe(10n ** 18n)
  })

  it("keeps the other calls' balances when one is refused and its second read never answers", async () => {
    const tokens = [dai, usdc]
    const expected = await throughMulticall(window, tokens)
    const lost = window[0]!
    refusing((call) => {
      if (!reads(call, lost)) return undefined
      if (compact(call)) return { error: { code: -32000, message: "out of gas" } }
      throw new TypeError("fetch failed")
    })

    const read = await readSipaHoldings(client, window, tokens)

    expect(read.balances.has(lost.toLowerCase())).toBe(false)
    expect(read.balances.get(window.at(-1)!.toLowerCase())!.get(dai)).toBeGreaterThan(0n)
    for (const [sipa, balances] of read.balances)
      expect(balances).toEqual(expected.balances.get(sipa))
    expect(read.balances.size).toBeGreaterThan(window.length / 2)
  })

  it.each<[string, (signal: AbortSignal) => Promise<Response>]>([
    ["drops the connection", () => Promise.reject(new TypeError("fetch failed"))],
    [
      "never answers",
      (signal) =>
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    ],
  ])("throws, and sends no larger request, when the RPC %s", async (_, answer) => {
    const bytes: number[] = []
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      bytes.push((init.body as string).length)
      return answer(init.signal!)
    })
    const impatient = createPublicClient({
      chain: foundry,
      transport: http(l1.rpcUrl, { batch: true, timeout: 200, retryCount: 0 }),
    }) as PublicClient

    await expect(readSipaHoldings(impatient, window, [dai, usdc])).rejects.toThrow()

    expect(bytes).toHaveLength(1)
    expect(bytes[0]).toBeLessThan(170_000)
  })

  it("reads again through Multicall3 when the balances outgrow what a call returns", async () => {
    const sipas = window.slice(0, 1_500)
    const expected = await throughMulticall(sipas, [EVERYONE])

    const read = await readSipaHoldings(client, sipas, [EVERYONE])

    expect(read).toEqual(expected)
    expect(read.balances.get(sipas[1_499]!.toLowerCase())!.get(EVERYONE)).toBe(5n)
  })

  it("keeps each call within an EVM's limit on creation code", async () => {
    const bodies = sent()

    // With no token to read, only the size of the call bounds its addresses.
    await readSipaHoldings(client, window, [])

    const calls = JSON.parse(bodies[0]!) as { params: [{ data: Hex }] }[]
    for (const { params } of calls)
      expect(params[0].data.length / 2 - 1).toBeLessThanOrEqual(49_152)
  })

  it("fails for want of gas rather than report a read that ran out as failed", async () => {
    const tokens = [dai, usdc]
    const sipas = window.slice(0, 3)
    const data = encodeHoldingsRead(tokens, sipas)
    const whole = decodeHoldingsRead((await client.call({ data })).data!, tokens, sipas)
    expect(whole.balances.get(sipas[0]!.toLowerCase())!.size).toBe(3)

    const answered: bigint[] = []
    for (let gas = 60_000n; gas < 400_000n; gas += 1_000n) {
      const [answer] = await Promise.allSettled([client.call({ data, gas })])
      if (answer.status === "rejected") continue
      answered.push(gas)
      const { balances } = decodeHoldingsRead(answer.value.data!, tokens, sipas)
      expect(balances).toEqual(whole.balances)
    }

    // The sweep crossed the limit: some gas was too little, and some enough.
    expect(answered.length).toBeGreaterThan(0)
    expect(answered[0]).toBeGreaterThan(60_000n)
  })

  it("answers ETH alone when no token is listed", async () => {
    const [sipa] = window
    await l1.chain.setBalance(sipa!, 9n)
    const { balances } = await readSipaHoldings(client, [sipa!], [])
    expect(balances).toEqual(new Map([[sipa!.toLowerCase(), new Map([[zeroAddress, 9n]])]]))
  })
})
