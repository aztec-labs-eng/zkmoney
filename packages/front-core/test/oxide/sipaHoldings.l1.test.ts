// @vitest-environment node
/**
 * The scan's compact balance read on a real EVM, held to the Multicall3 read it stands in for: over
 * every address two deployments' resolvers could have handed out, both find the same balances and
 * the same failed reads, and an RPC that refuses or drops the compact read loses none of them.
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
import {
  createSipaHoldingsReader,
  readSipaHoldingsAtHead,
  type SipaHoldingsReader,
} from "@obsidion/sdk"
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
import { l1PublicClient, l1Transport } from "../../src/engine/page/pageChain"
import {
  createResolverPassReads,
  createResolverWindow,
  RESOLVER_SLOTS,
  type ResolverCandidate,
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
/** Every address of both deployments' windows, and what each was derived from. */
let window: Address[]
let candidates: ResolverCandidate[]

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

  candidates = await createResolverWindow(RESOLVER_SLOTS)(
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

describe("createSipaHoldingsReader on a real EVM", () => {
  it("finds what the Multicall3 read finds, in one request that carries each address once", async () => {
    const tokens = [dai, REVERTS, usdc, SHORT, PICKY, ETH_MARKER]
    const expected = await throughMulticall(window, tokens)
    const bodies = sent()

    const read = await createSipaHoldingsReader()(client, window, tokens)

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

    const read = await createSipaHoldingsReader()(client, sipas, tokens)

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

    const read = await createSipaHoldingsReader()(client, window, tokens)

    expect(read.balances.has(lost.toLowerCase())).toBe(false)
    expect(read.balances.get(window.at(-1)!.toLowerCase())!.get(dai)).toBeGreaterThan(0n)
    for (const [sipa, balances] of read.balances)
      expect(balances).toEqual(expected.balances.get(sipa))
    expect(read.balances.size).toBeGreaterThan(window.length / 2)
  })

  it("reads again through Multicall3 when the balances outgrow what a call returns", async () => {
    const sipas = window.slice(0, 1_500)
    const expected = await throughMulticall(sipas, [EVERYONE])

    const read = await createSipaHoldingsReader()(client, sipas, [EVERYONE])

    expect(read).toEqual(expected)
    expect(read.balances.get(sipas[1_499]!.toLowerCase())!.get(EVERYONE)).toBe(5n)
  })

  it("keeps each call within an EVM's limit on creation code", async () => {
    const bodies = sent()

    // With no token to read, only the size of the call bounds its addresses.
    await createSipaHoldingsReader()(client, window, [])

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
    const { balances } = await createSipaHoldingsReader()(client, [sipa!], [])
    expect(balances).toEqual(new Map([[sipa!.toLowerCase(), new Map([[zeroAddress, 9n]])]]))
  })
})

describe("an RPC that never answers the compact read", () => {
  /** Both ends of the first deployment's window, more than one Multicall3 call takes. */
  const some = () => [...window.slice(0, 200), ...window.slice(1_240, 1_440)]

  /** What each of `times` reads of `sipas` found, and the size of its largest request. */
  async function repeat(
    read: SipaHoldingsReader,
    bytes: number[],
    times: number,
    sipas = some(),
    client = impatient(),
  ) {
    const passes: { balances?: Map<string, Map<string, bigint>>; largest: number }[] = []
    for (let i = 0; i < times; i++) {
      bytes.length = 0
      const [answer] = await Promise.allSettled([read(client, sipas, [dai, usdc])])
      passes.push({
        ...(answer.status === "fulfilled" ? { balances: answer.value.balances } : {}),
        largest: Math.max(...bytes),
      })
    }
    return passes
  }

  it("finds every balance on every pass, and sends the compact read less and less", async () => {
    const { balances } = await throughMulticall(some(), [dai, usdc])
    let tried = 0
    const bytes = refusing((call) => {
      if (!compact(call)) return undefined
      tried += 1
      throw dropped()
    })

    const passes = await repeat(createSipaHoldingsReader(), bytes, 20)

    for (const pass of passes) expect(pass.balances).toEqual(balances)
    // Passes 1, 2, 4, 8 and 16.
    expect(tried).toBe(5)
  })

  it.each<[string, () => typeof silence]>([
    [
      "is dropped",
      () => {
        throw dropped()
      },
    ],
    ["times out", () => silence],
  ])(
    "waits for three misses in a row where the compact read answered before and now %s, then returns to it",
    async (_, lose) => {
      // Each pass reads another share of the addresses, as a scan over several deployments does.
      const shares = [window.slice(0, 200), window.slice(200, 400), window.slice(1_240, 1_440)]
      const [, , paid] = shares
      const { balances } = await throughMulticall(paid!, [dai, usdc])
      let drops = false
      const bytes = refusing((call) => {
        return drops && compact(call) ? lose() : undefined
      })
      const read = createSipaHoldingsReader()
      const pass = async (sipas: Address[]) =>
        (await repeat(read, bytes, 1, sipas, impatient(2_000)))[0]!
      for (const share of shares) expect((await pass(share)).balances?.size).toBe(share.length)

      drops = true
      for (const share of shares.slice(0, 2)) {
        const missed = await pass(share)
        expect(missed.balances).toBeUndefined()
        expect(missed.largest).toBeLessThan(COMPACT_BYTES)
      }
      expect((await pass(paid!)).balances).toEqual(balances)

      drops = false
      const after = await pass(paid!)
      expect(after.balances).toEqual(balances)
      expect(after.largest).toBeLessThan(COMPACT_BYTES)
    },
  )

  it.each<[string, (signal: AbortSignal) => Promise<Response>]>([
    ["drops every connection", () => Promise.reject(dropped())],
    ["never answers", silence],
    ["refuses every request", async () => new Response("busy", { status: 503 })],
  ])("sends few large requests, one at a time, to one that %s", async (_, answer) => {
    const bytes: number[] = []
    const large: number[] = []
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      const size = (init.body as string).length
      bytes.push(size)
      if (size > COMPACT_BYTES) large.push(size)
      return answer(init.signal!)
    })

    const passes = await repeat(createSipaHoldingsReader(), bytes, 20, window, impatient(100))

    for (const pass of passes) expect(pass.balances).toBeUndefined()
    // One on each of passes 1, 2, 4, 8 and 16.
    expect(large).toHaveLength(5)
    expect(Math.max(...large)).toBeLessThan(500_000)
  })

  it.each<[string, number, () => () => Address[]]>([
    ["the same list each pass", 4, () => () => window.slice(0, 1_440)],
    [
      "a share of several deployments' lists each pass",
      3,
      () => {
        const share = createResolverPassReads()
        return () => share(candidates).map((c) => c.sipaAddress)
      },
    ],
  ])(
    "gets to every address, with %s, when it takes only a few Multicall3 calls in a row",
    async (_, takes, passOf) => {
      let taken = 0
      const bytes = refusing((call) => {
        if (compact(call) || ++taken > takes) throw dropped()
        return undefined
      })
      const read = createSipaHoldingsReader()
      const pass = passOf()

      const asked = new Set<string>()
      const found = new Map<string, Map<string, bigint>>()
      for (let i = 0; i < 6; i++) {
        taken = 0
        const sipas = pass()
        for (const sipa of sipas) asked.add(sipa.toLowerCase())
        const [answer] = await repeat(read, bytes, 1, sipas)
        for (const [sipa, held] of answer!.balances ?? []) found.set(sipa, held)
      }

      vi.unstubAllGlobals()
      const { balances } = await throughMulticall([...asked] as Address[], [dai, usdc])
      expect(found).toEqual(balances)
    },
  )
})
