// @vitest-environment node
/**
 * The bridge-in tracker's fake origin chain, held to the real JSON-RPC reader on the L1 sim with
 * automine off: the same sends and mines answer the same reads on both.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { startL1Sim } from "@obsidion/l1-sim"
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeFunctionData,
  erc20Abi,
  http,
  parseGwei,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { deployContract } from "@obsidion/l1-contracts/deploy/index.js"
import { MintableTokenAbi, MintableTokenBytecode } from "@obsidion/l1-contracts/artifacts.js"
import { rpcOriginChain } from "../../src/core/services/crossChain/rpcOriginChain"
import type { OriginChain } from "../../src/engine/deposits/bridgeInTracker"
import { DEPOSITOR, fakeChain, type ChainTx } from "./fakeOriginChain"

const sender = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
)
const OTHER = "0x00000000000000000000000000000000000000c2" as Address
const UNSEEN = `0x${"ee".repeat(32)}` as Hex
const TOKEN = { symbol: "DAI", decimals: 18 }
const CHAIN_ID = foundry.id

/** One origin chain as a case drives it. */
interface Chain {
  origin: OriginChain
  from: Address
  token: Address
  /** Sends `data` to the token at `nonce`; `reverts` sends a call that reverts once mined. */
  send(nonce: number, reverts?: boolean): Promise<Hex>
  mine(): Promise<void>
}

const transfer = (amount: bigint) =>
  encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [OTHER, amount] })
const PAYS = transfer(0n)
const OVERDRAWS = transfer(10n ** 30n)

let stop: () => Promise<void>
let l1: Chain
let fake: Chain

beforeAll(async () => {
  const started = await startL1Sim({ hardfork: "osaka" })
  stop = started.stop
  const transport = http(started.rpcUrl)
  const client = createPublicClient({ chain: foundry, transport, cacheTime: 0 })
  const wallet = createWalletClient({ account: sender, chain: foundry, transport })
  const test = createTestClient({ chain: foundry, mode: "anvil", transport })
  const token = await deployContract(wallet, client, MintableTokenAbi, MintableTokenBytecode, [
    "Dai",
    TOKEN.symbol,
    TOKEN.decimals,
  ])
  await test.setAutomine(false)
  l1 = {
    origin: rpcOriginChain(() => client),
    from: sender.address,
    token,
    send: (nonce, reverts) =>
      wallet.sendTransaction({
        to: token,
        data: reverts ? OVERDRAWS : PAYS,
        nonce,
        gas: 100_000n,
        maxFeePerGas: parseGwei("10"),
        maxPriorityFeePerGas: parseGwei("1"),
      }),
    mine: () => test.mine({ blocks: 1 }),
  }

  const chain = fakeChain(TOKEN)
  const pending: Partial<ChainTx>[] = []
  let sent = 0
  fake = {
    origin: chain.origin,
    from: DEPOSITOR,
    token,
    async send(nonce, reverts) {
      const hash = `0x${(++sent).toString(16).padStart(64, "0")}` as Hex
      chain.send(hash, nonce)
      pending.push({
        hash,
        nonce,
        to: token,
        input: reverts ? OVERDRAWS : PAYS,
        status: reverts ? "reverted" : "success",
      })
      return hash
    },
    mine: async () => chain.mine(pending.splice(0)),
  }
}, 120_000)
afterAll(() => stop?.())

describe.each(["the L1 sim", "the fake"] as const)("%s", (name) => {
  const chain = () => (name === "the L1 sim" ? l1 : fake)

  it("knows a sent call's nonce before it mines, with no receipt and its nonce unpassed", async () => {
    const { origin, from, send, mine } = chain()
    const nonce = await origin.minedCount(CHAIN_ID, from)
    const hash = await send(nonce)
    expect(await origin.receipt(CHAIN_ID, hash)).toBeUndefined()
    expect(await origin.nonce(CHAIN_ID, hash)).toBe(nonce)
    expect(await origin.minedCount(CHAIN_ID, from)).toBe(nonce)
    await mine()
  })

  it("finds a mined call at its block, counted from that block on", async () => {
    const { origin, from, token, send, mine } = chain()
    const nonce = await origin.minedCount(CHAIN_ID, from)
    const hash = await send(nonce)
    await mine()
    const head = await origin.head(CHAIN_ID)
    expect(await origin.receipt(CHAIN_ID, hash)).toBe("success")
    expect(await origin.nonce(CHAIN_ID, hash)).toBe(nonce)
    expect(await origin.minedCount(CHAIN_ID, from, head.number)).toBe(nonce + 1)
    expect(await origin.minedCount(CHAIN_ID, from, head.number - 1n)).toBe(nonce)
    const mined = await origin.minedIn(CHAIN_ID, head.number, from, nonce)
    expect(mined).toMatchObject({ hash, input: PAYS })
    expect(mined?.to?.toLowerCase()).toBe(token.toLowerCase())
    expect(await origin.minedIn(CHAIN_ID, head.number, from, nonce + 1)).toBeUndefined()
  })

  it("reads a reverted call's receipt as reverted", async () => {
    const { origin, from, send, mine } = chain()
    const hash = await send(await origin.minedCount(CHAIN_ID, from), true)
    await mine()
    expect(await origin.receipt(CHAIN_ID, hash)).toBe("reverted")
  })

  it("knows nothing of a hash it never saw", async () => {
    const { origin } = chain()
    expect(await origin.receipt(CHAIN_ID, UNSEEN)).toBeUndefined()
    expect(await origin.nonce(CHAIN_ID, UNSEEN)).toBeUndefined()
  })

  it("moves its head a block per mine, its time in whole seconds of ms", async () => {
    const { origin, mine } = chain()
    const before = await origin.head(CHAIN_ID)
    await mine()
    const after = await origin.head(CHAIN_ID)
    expect(after.number).toBe(before.number + 1n)
    expect(after.time).toBeGreaterThanOrEqual(before.time)
    expect(after.time % 1000).toBe(0)
  })

  it("reads a token's symbol and decimals", async () => {
    const { origin, token } = chain()
    expect(await origin.token(CHAIN_ID, token)).toEqual(TOKEN)
  })
})
