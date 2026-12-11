// The CLI's account keeps the `MovesAccount` contract on the running sandbox.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { TxHash } from "@aztec-labs/stdlib/tx"
import type { SkyEscrowHolding } from "@obsidion/core/oxide"
import {
  createWithdrawals,
  memoryBackend,
  memoryStore,
  openDatabase,
  savingsHoldings,
  skyEscrowRoutes,
} from "@obsidion/front-core/headless"
import { readPortalDeposits, registerBroadcaster } from "@obsidion/sdk"
import { depositThroughPortal } from "@obsidion/sdk/test"
import { MockSUsdsAbi } from "@obsidion/l1-contracts/abis/MockSUsds.js"
import { createWalletClient, http, parseAbi, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { afterAll, beforeAll, beforeEach, describe } from "vitest"
import type { MoveL1 } from "../../../../front-core/test/services/moves/moveRoutesContract"
import { movesAccountContract } from "../../../../front-core/test/services/moves/movesAccountContract"
import {
  createAccount,
  fundAccount,
  openAccount,
  type OpenedAccount,
} from "../../scripts/holdings/account"
import { nodeAccount } from "../../scripts/holdings/nodeAccount"
import { readServed, servedProfileUrl } from "../../scripts/holdings/served"
import { fundedDepositorKey } from "../../scripts/lib/sandboxTokenDeposit"
import { withholdingNode } from "./withholdingNode"

const PROFILE_URL = servedProfileUrl()
const AMOUNT = 10n * 10n ** 18n
const ALIAS = "contract"
const erc20Abi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
])

/**
 * The contract's cases no account on a real wallet meets. Reported on LABS-145, not worked around:
 * no executor-rail salt derivation exists, so `salts` refuses that rail as the browser's account
 * does; and the wallet sends one tx at a time, holding its turn through `onTxHash`, so a second
 * burn cannot reach its handler while the first's is held.
 */
const UNMET = new Set([
  "derives the same salts for a nonce, and others for another nonce or rail",
  "gives two burns in flight at once their own hash and withdrawal id",
])
/** Needs the burn unreleased once its epoch is proven; the stack's relayer releases it first. */
const RACES_RELAYER =
  "gives a burn's release arguments once its epoch is proven, and refuses them before"

const served = await readServed(PROFILE_URL)
const sky = served.holdings.holdings.filter((h): h is SkyEscrowHolding => h.rail === "skyEscrow")
const holding = savingsHoldings(served.holdings, served.listed).find(
  (h): h is SkyEscrowHolding => h.rail === "skyEscrow",
)
if (!holding) throw new Error(`the sandbox at ${PROFILE_URL} serves no Sky escrow holding`)

const stateDir = mkdtempSync(join(tmpdir(), "holdings-contract-"))
const env = { stateDir, served }
const withheld = withholdingNode(createAztecNodeClient(served.nodeUrl))
let opened: OpenedAccount | undefined
const account = () => {
  if (!opened) throw new Error("the account did not open")
  return opened
}

// The account contract hands its L1 to the subject only; this one's chain is the sandbox's.
const unused = (): never => {
  throw new Error("the account contract makes no L1 move through its harness")
}
const sandboxL1: MoveL1 = {
  mine: unused,
  deposit: unused,
  release: unused,
  run: unused,
  fund: unused,
  send: unused,
  sharePrice: unused,
  withdrawalFee: 0n,
}

/** Makes `key`'s account `shares` of the held token: a vault deposit of minted USDS. */
async function mintShares(key: Hex, vault: Address, shares: bigint) {
  const { l1, l1RpcUrl } = account()
  const owner = privateKeyToAccount(key)
  const sender = createWalletClient({ account: owner, chain: foundry, transport: http(l1RpcUrl) })
  const read = { address: vault, abi: MockSUsdsAbi } as const
  const usds = await l1.readContract({ ...read, functionName: "USDS" })
  // One unit over what the shares redeem for: the deposit rounds its shares down.
  const redeemed = await l1.readContract({
    ...read,
    functionName: "convertToAssets",
    args: [shares],
  })
  const assets = redeemed + 1n
  const token = { address: usds, abi: erc20Abi } as const
  for (const hash of [
    await sender.writeContract({ ...token, functionName: "mint", args: [owner.address, assets] }),
    await sender.writeContract({ ...token, functionName: "approve", args: [vault, assets] }),
    await sender.writeContract({ ...read, functionName: "deposit", args: [assets, owner.address] }),
  ])
    await l1.waitForTransactionReceipt({ hash })
}

const routes = () => {
  const { l1, wallet } = account()
  return skyEscrowRoutes({
    l1,
    broadcaster: (address) => registerBroadcaster(wallet, wallet.contractService, address),
  })
}

beforeAll(async () => {
  await createAccount(env, ALIAS)
  opened = await openAccount(env, ALIAS, withheld.node)
  await fundAccount(opened, holding.base, 10n * AMOUNT)
})

afterAll(async () => {
  await opened?.close()
  rmSync(stateDir, { recursive: true, force: true })
})

beforeEach(({ task, skip }) => {
  if (UNMET.has(task.name)) skip("no account on a real wallet meets this case")
  if (task.name === RACES_RELAYER)
    skip(
      "the stack's relayer releases a burn once its epoch is proven, before its arguments are read",
    )
})

describe("nodeAccount keeps the MovesAccount contract", () => {
  movesAccountContract({
    l1: () => sandboxL1,
    routes,
    // Each case's burns save under the contract's own ids, so each gets its own records.
    account: () =>
      nodeAccount({
        opened: account(),
        sky,
        vaults: [],
        withdrawals: createWithdrawals({ db: openDatabase(memoryBackend()), now: Date.now }),
        live: memoryStore<ReadonlySet<string>>(new Set()),
        now: Date.now,
      }),
    holding,
    amount: AMOUNT,
    claimable: async (_, { address }) => {
      const { l1, l1RpcUrl, wallet, advance } = account()
      const port = routes()
      // Uncached: the client keeps a head it read for a few seconds.
      const head = () => l1.getBlockNumber({ cacheTime: 0 })
      const from = await head()
      const depositorKey = await fundedDepositorKey(l1RpcUrl)
      const token = holding.held.underlying as Address
      await mintShares(depositorKey, token, AMOUNT)
      const made = await depositThroughPortal({
        l1RpcUrl,
        node: wallet.node,
        token,
        portal: holding.held.portal as Address,
        depositorKey,
        recipient: address,
        amount: AMOUNT,
        advance,
      })
      const secret = Fr.fromString(made.messageSecret)
      const commitment = await port.commitment(secret, address)
      const [found] = await readPortalDeposits(
        l1,
        [holding.held.portal as Address],
        [commitment],
        from,
        await head(),
      )
      if (!found) throw new Error("the portal shows no deposit just made")
      const { timestamp } = await l1.getBlock({ blockNumber: found.blockNumber })
      const at = Number(timestamp) * 1000
      return {
        inboxIndex: found.index,
        amount: found.amount,
        messageKey: found.key,
        at,
        secret,
        recipient: address,
      }
    },
    withhold: async (_, messageKey) => {
      const land = withheld.withholdMessage(messageKey)
      // A message lands in a block: the PXE keeps what it read of the block before.
      return async () => {
        land()
        await account().advance()
      }
    },
    unindex: async (_, txHash) => {
      const index = withheld.withholdEffect(txHash)
      return async () => index()
    },
    unprove: async () => {
      throw new Error("the sandbox skips the case that holds a burn unproven")
    },
    burnedAt: async (_, txHash) => {
      const { node } = account().wallet
      const { blockNumber } = await node.getTxReceipt(TxHash.fromString(txHash))
      const block = blockNumber === undefined ? undefined : await node.getBlockData(blockNumber)
      if (!block) throw new Error(`no block of ${txHash}`)
      return Number(block.header.globalVariables.timestamp) * 1000
    },
  })
})
