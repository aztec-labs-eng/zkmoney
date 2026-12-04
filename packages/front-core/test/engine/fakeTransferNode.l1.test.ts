// @vitest-environment node
/**
 * The fake node the registration-payment suites run on, held to the L1 sim with automine off, as
 * anvil runs it: the same sends, mines, drops and replacements answer the same reads on both.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { startL1Sim } from "@obsidion/l1-sim"
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  erc20Abi,
  http,
  parseGwei,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { deployContract } from "@obsidion/l1-contracts/deploy/index.js"
import { MintableTokenAbi, MintableTokenBytecode } from "@obsidion/l1-contracts/artifacts.js"
import { FakeTransferNode, type TransferNodeClient, type TransferSend } from "./fakeTransferNode"

const sender = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
)
const FROM = sender.address
const TO = "0x00000000000000000000000000000000000000c1" as Address
const OTHER = "0x00000000000000000000000000000000000000c2" as Address
const UNSEEN = `0x${"ee".repeat(32)}` as Hex
const HELD = 10n ** 18n

/** One node as a case drives it. */
interface Node {
  client: TransferNodeClient
  token: Address
  send(s: Omit<TransferSend, "from" | "token">): Promise<Hex>
  mine(): Promise<void>
  drop(hash: Hex): Promise<void>
  balanceOf(holder: Address): Promise<bigint>
}

let stop: () => Promise<void>
let l1: Node
let fake: Node

beforeAll(async () => {
  const started = await startL1Sim({ hardfork: "osaka" })
  stop = started.stop
  const transport = http(started.rpcUrl)
  const chain = createPublicClient({ chain: foundry, transport, cacheTime: 0, pollingInterval: 50 })
  const wallet = createWalletClient({ account: sender, chain: foundry, transport })
  const test = createTestClient({ chain: foundry, mode: "anvil", transport })
  const token = await deployContract(wallet, chain, MintableTokenAbi, MintableTokenBytecode, [
    "Dai",
    "DAI",
    18,
  ])
  await chain.waitForTransactionReceipt({
    hash: await wallet.writeContract({
      address: token,
      abi: MintableTokenAbi,
      functionName: "mint",
      args: [FROM, HELD],
    }),
  })
  await test.setAutomine(false)
  // Each send pays more than the last, so one at a pending nonce replaces it.
  let fee = 10n
  l1 = {
    client: chain as unknown as TransferNodeClient,
    token,
    send: (s) =>
      wallet.writeContract({
        address: token,
        abi: erc20Abi,
        functionName: "transfer",
        args: [s.to, s.amount ?? 0n],
        nonce: s.nonce,
        gas: 100_000n,
        maxFeePerGas: parseGwei(String((fee += 10n))),
        maxPriorityFeePerGas: parseGwei(String(fee / 2n)),
      }),
    mine: () => test.mine({ blocks: 1 }),
    drop: (hash) => test.dropTransaction({ hash }),
    balanceOf: (holder) =>
      chain.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [holder],
      }),
  }
  const node = new FakeTransferNode()
  node.setBalance(FROM, token, HELD)
  fake = {
    client: node.client,
    token,
    send: async (s) => node.send({ ...s, from: FROM, token }),
    mine: async () => node.mine(),
    drop: async (hash) => node.drop(hash),
    balanceOf: async (holder) => node.balanceOf(holder, token),
  }
}, 120_000)
afterAll(() => stop?.())

describe.each(["the L1 sim", "the fake"] as const)("%s", (name) => {
  const node = () => (name === "the L1 sim" ? l1 : fake)
  const count = () => node().client.getTransactionCount({ address: FROM, blockTag: "latest" })

  it("knows a sent transfer's sender and nonce, with no receipt and its nonce unpassed", async () => {
    const n = node()
    const nonce = await count()
    const hash = await n.send({ to: TO, amount: 1n })
    expect(await n.client.getTransaction({ hash })).toMatchObject({
      from: FROM.toLowerCase(),
      nonce,
    })
    await expect(n.client.getTransactionReceipt({ hash })).rejects.toBeInstanceOf(
      TransactionReceiptNotFoundError,
    )
    expect(await count()).toBe(nonce)
    await n.mine()
  })

  it("mines it: a success receipt, the funds moved and its nonce passed", async () => {
    const n = node()
    const [nonce, before] = [await count(), await n.balanceOf(TO)]
    const hash = await n.send({ to: TO, amount: 5n })
    await n.mine()
    expect(await n.client.getTransactionReceipt({ hash })).toMatchObject({ status: "success" })
    expect(await n.client.waitForTransactionReceipt({ hash })).toMatchObject({ status: "success" })
    expect(await n.balanceOf(TO)).toBe(before + 5n)
    expect(await count()).toBe(nonce + 1)
  })

  it("knows nothing of a hash it never saw", async () => {
    const { client } = node()
    await expect(client.getTransaction({ hash: UNSEEN })).rejects.toBeInstanceOf(
      TransactionNotFoundError,
    )
    await expect(client.getTransactionReceipt({ hash: UNSEEN })).rejects.toBeInstanceOf(
      TransactionReceiptNotFoundError,
    )
  })

  it("forgets a dropped transfer; another mined at its nonce passes it with no receipt", async () => {
    const n = node()
    const nonce = await count()
    const dropped = await n.send({ to: TO, amount: 1n })
    await n.drop(dropped)
    await expect(n.client.getTransaction({ hash: dropped })).rejects.toBeInstanceOf(
      TransactionNotFoundError,
    )
    await n.send({ to: OTHER, amount: 1n, nonce })
    await n.mine()
    await expect(n.client.getTransactionReceipt({ hash: dropped })).rejects.toBeInstanceOf(
      TransactionReceiptNotFoundError,
    )
    expect(await count()).toBe(nonce + 1)
  })

  it.each([
    ["replaced", { to: OTHER, amount: 2n }],
    ["repriced", { to: TO, amount: 1n }],
  ] as const)(
    "reports a resend at the nonce as %s to a wait, with its receipt",
    async (reason, again) => {
      const n = node()
      const nonce = await count()
      const first = await n.send({ to: TO, amount: 1n })
      const replaced: { reason?: string; hash?: Hex } = {}
      const waiting = n.client.waitForTransactionReceipt({
        hash: first,
        onReplaced: (r) => Object.assign(replaced, { reason: r.reason, hash: r.transaction.hash }),
      })
      // The wait reads the transaction before it is replaced, as a sender's does.
      await new Promise((resolve) => setTimeout(resolve, 500))
      const second = await n.send({ ...again, nonce })
      await n.mine()
      expect(await waiting).toMatchObject({ status: "success", transactionHash: second })
      expect(replaced).toEqual({ reason, hash: second })
      await expect(n.client.getTransaction({ hash: first })).rejects.toBeInstanceOf(
        TransactionNotFoundError,
      )
    },
  )

  it("mines a transfer its sender cannot cover as reverted, and moves nothing", async () => {
    const n = node()
    const before = await n.balanceOf(TO)
    const hash = await n.send({ to: TO, amount: HELD * 2n })
    await n.mine()
    expect(await n.client.getTransactionReceipt({ hash })).toMatchObject({ status: "reverted" })
    expect(await n.balanceOf(TO)).toBe(before)
  })
})
