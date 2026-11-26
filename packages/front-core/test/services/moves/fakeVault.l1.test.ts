// @vitest-environment node
/**
 * The moves fixtures' vault, held to a real ERC-4626 on the L1 sim: the share reads the Sky rail's
 * port sends answer the same on both, rounding included, at the fake's share price.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { startL1Sim } from "@obsidion/l1-sim"
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  erc4626Abi,
  http,
  type Address,
  type PublicClient,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { deployContract } from "@obsidion/l1-contracts/deploy/index.js"
import { MintableTokenAbi, MintableTokenBytecode } from "@obsidion/l1-contracts/artifacts.js"
import { MockSUsdsAbi, MockSUsdsBytecode } from "@obsidion/l1-contracts/abis/MockSUsds.js"
import { SKY_HOLDING, fakeL1 } from "./fixtures"

const deployer = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
)
const WAD = 10n ** 18n
const AMOUNTS = [0n, 1n, 19n, 20n, 21n, WAD, 3n * WAD + 1n, 123_456_789_012_345_678_901n]

let stop: () => Promise<void>
let chain: PublicClient
let vault: Address
const fake = fakeL1()

beforeAll(async () => {
  const l1 = await startL1Sim({ hardfork: "osaka" })
  stop = l1.stop
  chain = createPublicClient({ chain: foundry, transport: http(l1.rpcUrl), cacheTime: 0 })
  const wallet = createWalletClient({
    account: deployer,
    chain: foundry,
    transport: http(l1.rpcUrl),
  })
  const usds = await deployContract(wallet, chain, MintableTokenAbi, MintableTokenBytecode, [
    "USDS",
    "USDS",
    18,
  ])
  vault = await deployContract(wallet, chain, MockSUsdsAbi, MockSUsdsBytecode, [
    usds,
    deployer.address,
  ])
  const hash = await wallet.writeContract({
    account: deployer,
    chain: foundry,
    address: vault,
    abi: MockSUsdsAbi,
    functionName: "setPricePerShare",
    args: [(fake.price.assets * WAD) / fake.price.shares],
  })
  await chain.waitForTransactionReceipt({ hash })
}, 180_000)

afterAll(async () => {
  await stop?.()
})

describe("the fake vault", () => {
  it.each(["convertToAssets", "convertToShares"] as const)(
    "answers %s as the real vault does",
    async (functionName) => {
      const read = (client: Pick<PublicClient, "readContract">, address: Address) =>
        Promise.all(
          AMOUNTS.map((amount) =>
            client.readContract({ address, abi: erc4626Abi, functionName, args: [amount] }),
          ),
        )
      expect(await read(fake.client, SKY_HOLDING.held.token as Address)).toEqual(
        await read(chain, vault),
      )
    },
  )

  it("names its shares as the real vault does", async () => {
    const facts = (client: Pick<PublicClient, "readContract">, address: Address) =>
      Promise.all([
        client.readContract({ address, abi: erc20Abi, functionName: "symbol" }),
        client.readContract({ address, abi: erc20Abi, functionName: "decimals" }),
      ])
    expect(await facts(fake.client, SKY_HOLDING.held.token as Address)).toEqual(
      await facts(chain, vault),
    )
  })
})
