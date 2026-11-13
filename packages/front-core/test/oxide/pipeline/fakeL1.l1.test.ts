// @vitest-environment node
/**
 * The fake L1 the pipeline suites run on, held to a real EVM: each read the pipeline makes, sent
 * through the sdk to an L1 sim (@obsidion/l1-sim) with the real contracts and to the fake built from
 * the same inputs, answers the same. The portal's `Deposit` log and `TX_AMOUNT_CAP` need the rollup
 * stack, which the sim does not run; the SIPA rows e2e reads them on the light node.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { deployMulticall3 } from "@aztec-labs/ethereum/contracts"
import { startL1Sim } from "@obsidion/l1-sim"
import { createLogger } from "@aztec-labs/foundation/log"
import {
  BaseError,
  ContractFunctionZeroDataError,
  createPublicClient,
  createWalletClient,
  erc20Abi,
  erc4626Abi,
  http,
  parseEther,
  zeroAddress,
  type Address,
  type PublicClient,
  type WalletClient,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  blessSIPAImplementation,
  deployContract,
  deployForwardingTable,
  deployMockPortal,
  deployNameRegistry,
  deploySIPAFactory,
  deploySIPAImplementations,
  deployAddPasskeySIPA,
  DEFAULT_FORWARDING_TABLE_INTENTS,
  MintableTokenAbi,
  MintableTokenBytecode,
  readForwardingTableRow,
  SipaIntent,
} from "@oxide/l1-contracts"
import { MockSUsdsAbi, MockSUsdsBytecode } from "@oxide/l1-contracts/abis/MockSUsds.js"
import {
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
} from "@oxide/l1-contracts/abis/MockV3Aggregator.js"
import {
  readBlessedImplementations,
  readDepositSIPAImplementation,
  readRegistrationSIPAImplementation,
  readSipaCloneImplementation,
  readSipaHoldingsAtHead,
  readSipaIntent,
  readSipaPortalTerms,
  readSweepEmitters,
  readAssetUsd,
  readTokenTransfers,
} from "@obsidion/sdk"
import { FakeL1 } from "./fakeL1"

const deployer = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
)
const SIPA = "0x00000000000000000000000000000000000005a1" as Address
const OTHER = "0x00000000000000000000000000000000000005a2" as Address
const UNLISTED = "0x00000000000000000000000000000000000000ee" as Address

let stop: () => Promise<void>
let chain: PublicClient
let wallet: WalletClient
let fake: FakeL1
let token: Address
let factory: Address
let table: Address
let portal: Address
let implementations: Awaited<ReturnType<typeof deploySIPAImplementations>>
let firstUserOp: Address
let laterUserOp: Address
let vault: Address
/** The vault's blocks before and after its share price rose. */
let priced: [bigint, bigint]
/** USD feeds: one answering now, one whose answer is ancient. */
let feed: Address
let staleFeed: Address
const ETH_USD = 1_930_61000000n
const transfers: `0x${string}`[] = []

const send = async (hash: `0x${string}`) => {
  await chain.waitForTransactionReceipt({ hash })
  return hash
}

beforeAll(async () => {
  const l1 = await startL1Sim({ hardfork: "osaka" })
  stop = l1.stop
  // Uncached: each test reads the head its transfers were mined under.
  chain = createPublicClient({ chain: foundry, transport: http(l1.rpcUrl), cacheTime: 0 })
  wallet = createWalletClient({ account: deployer, chain: foundry, transport: http(l1.rpcUrl) })
  await deployMulticall3(
    createExtendedL1Client([l1.rpcUrl], deployer, foundry),
    createLogger("fake-l1-contract"),
  )
  token = await deployContract(wallet, chain, MintableTokenAbi, MintableTokenBytecode, [
    "Dai",
    "DAI",
    18,
  ])
  portal = await deployMockPortal(wallet, chain, token, 7n)
  const nameRegistry = await deployNameRegistry(wallet, chain, deployer.address, deployer.address)
  factory = await deploySIPAFactory(wallet, chain, deployer.address)
  const rows = [{ token, portal, intents: DEFAULT_FORWARDING_TABLE_INTENTS }]
  table = await deployForwardingTable(wallet, chain, {
    owner: deployer.address,
    rollupVersion: 7n,
    beneficiary: deployer.address,
    rows,
  })
  implementations = await deploySIPAImplementations(wallet, chain, {
    sipaFactory: factory,
    forwardingTable: table,
    nameRegistry,
  })
  // The add-passkey implementation only refuses zero addresses; the deployer stands in for the two
  // targets this chain has no contract for.
  const addPasskey = () =>
    deployAddPasskeySIPA(wallet, chain, {
      accountFactory: deployer.address,
      nameRegistry,
      namePortal: deployer.address,
    })
  firstUserOp = await addPasskey()
  await blessSIPAImplementation(wallet, chain, factory, firstUserOp)
  laterUserOp = await addPasskey()
  await blessSIPAImplementation(wallet, chain, factory, laterUserOp)
  // The funder's money moves: into the SIPA twice, and once elsewhere; ETH reaches the SIPA.
  const write = async (functionName: "mint" | "transfer", to: Address, amount: bigint) =>
    send(
      await wallet.writeContract({
        account: deployer,
        chain: foundry,
        address: token,
        abi: MintableTokenAbi,
        functionName,
        args: [to, amount],
      }),
    )
  await write("mint", deployer.address, parseEther("10"))
  for (const [to, amount] of [
    [SIPA, parseEther("3")],
    [OTHER, parseEther("1")],
    [SIPA, parseEther("2")],
  ] as const)
    transfers.push(await write("transfer", to, amount))
  await send(
    await wallet.sendTransaction({
      account: deployer,
      chain: foundry,
      to: SIPA,
      value: parseEther("0.01"),
    }),
  )

  vault = await deployContract(wallet, chain, MockSUsdsAbi, MockSUsdsBytecode, [
    token,
    deployer.address,
  ])
  const before = await chain.getBlockNumber()
  await send(
    await wallet.writeContract({
      account: deployer,
      chain: foundry,
      address: vault,
      abi: MockSUsdsAbi,
      functionName: "setPricePerShare",
      args: [parseEther("1.05")],
    }),
  )
  priced = [before, await chain.getBlockNumber()]
  feed = await deployContract(wallet, chain, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
    8,
    ETH_USD,
  ])
  staleFeed = await deployContract(wallet, chain, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
    8,
    ETH_USD,
  ])
  await send(
    await wallet.writeContract({
      account: deployer,
      chain: foundry,
      address: staleFeed,
      abi: MockV3AggregatorAbi,
      functionName: "setUpdatedAt",
      args: [1n],
    }),
  )

  // The fake, built from the same inputs.
  fake = new FakeL1({ factory, table, portals: [portal] })
  fake.head = await chain.getBlockNumber()
  fake.token(token, "DAI", 18)
  const blessed = [
    [SipaIntent.Deposit, implementations.depositSIPAImplementation],
    [SipaIntent.Registration, implementations.registrationSIPAImplementation],
    [SipaIntent.AddPasskey, firstUserOp],
    [SipaIntent.AddPasskey, laterUserOp],
  ] as const
  for (const [intent, implementation] of blessed) fake.bless(intent, implementation, 1n)
  for (const row of rows)
    for (const fees of row.intents)
      fake.row(row.token, fees.intent, {
        portal: row.portal,
        beneficiary: deployer.address,
        ...fees,
      })
  fake.setBalance(deployer.address, token, parseEther("10"))
  fake.transfer(token, deployer.address, SIPA, parseEther("3"))
  fake.transfer(token, deployer.address, OTHER, parseEther("1"))
  fake.transfer(token, deployer.address, SIPA, parseEther("2"))
  fake.setBalance(SIPA, zeroAddress, parseEther("0.01"))
  fake.vault(
    vault,
    18,
    (block) => (block < priced[1] ? parseEther("1") : parseEther("1.05")),
    token,
  )
  fake.deployedAt.set(vault.toLowerCase(), priced[0])
  fake.feed(feed, ETH_USD)
  fake.feed(staleFeed, ETH_USD)
  fake.feeds.get(staleFeed.toLowerCase())!.updatedAt = 1n
}, 180_000)

afterAll(async () => {
  await stop?.()
})

/** The same read on both chains. */
async function both<T>(read: (client: PublicClient) => Promise<T>): Promise<[T, T]> {
  return [await read(chain), await read(fake.client)]
}

/** A log read without where it sits, which differs between the chains. */
const placeless = <T extends { blockNumber: bigint; txHash: string; logIndex: number }>(
  logs: T[],
) => logs.map((log) => ({ ...log, blockNumber: undefined, txHash: undefined, logIndex: undefined }))

describe("the fake L1 against the L1 sim", () => {
  it("answers the factory's implementations and blessed list as the factory does", async () => {
    for (const read of [
      (c: PublicClient) => readDepositSIPAImplementation(c, factory),
      (c: PublicClient) => readRegistrationSIPAImplementation(c, factory),
      (c: PublicClient) => readBlessedImplementations(c, factory, SipaIntent.AddPasskey, 0n),
      (c: PublicClient) => readSipaIntent(c, factory, SIPA),
      (c: PublicClient) => readSipaCloneImplementation(c, factory, SIPA),
    ]) {
      const [real, faked] = await both(read)
      expect(faked).toEqual(real)
    }
  })

  it("answers the table's rows, and refuses a token it does not list", async () => {
    for (const intent of [SipaIntent.Deposit, SipaIntent.Registration, SipaIntent.AddPasskey]) {
      const [real, faked] = await both((c) => readForwardingTableRow(c, table, token, intent))
      expect(faked).toEqual(real)
    }
    const [real, faked] = await both((c) =>
      readForwardingTableRow(c, table, UNLISTED, SipaIntent.Deposit),
    )
    expect(real).toBeUndefined()
    expect(faked).toBeUndefined()
  })

  it("fails the portal terms where the portal has no cap", async () => {
    const route = { forwardingTable: table, token, intent: SipaIntent.Deposit }
    await expect(readSipaPortalTerms(chain, route)).rejects.toThrow()
    await expect(readSipaPortalTerms(fake.client, route)).rejects.toThrow()
  })

  it("answers transfers in and out by side, and the holdings of each address", async () => {
    const head = await chain.getBlockNumber()
    for (const [side, addresses] of [
      ["to", [SIPA]],
      ["from", [deployer.address]],
    ] as const) {
      const [real, faked] = await both((c) =>
        readTokenTransfers(c, [token], side, addresses, 0n, head),
      )
      expect(placeless(faked)).toEqual(placeless(real))
      expect(real.length).toBeGreaterThan(0)
    }
    const [real, faked] = await both((c) =>
      readSipaHoldingsAtHead(c, [
        { sipa: SIPA, tokens: [token] },
        { sipa: OTHER, tokens: [token] },
      ]),
    )
    expect(faked.balances).toEqual(real.balances)
    expect(typeof faked.timestamp).toBe(typeof real.timestamp)
  })

  it("answers a vault's decimals and asset, its share price at each block, and none before it", async () => {
    for (const read of [
      (c: PublicClient) =>
        c.readContract({ address: vault, abi: erc20Abi, functionName: "decimals" }),
      (c: PublicClient) =>
        c.readContract({ address: vault, abi: erc4626Abi, functionName: "asset" }),
    ]) {
      const [real, faked] = await both(read)
      expect(faked).toBe(real)
    }
    const unborn = (c: PublicClient) =>
      c
        .readContract({
          address: vault,
          abi: erc4626Abi,
          functionName: "convertToAssets",
          args: [parseEther("1")],
          blockNumber: priced[0] - 1n,
        })
        .catch((err: BaseError) => err.walk((e) => e instanceof ContractFunctionZeroDataError))
    const [real, faked] = await both(unborn)
    expect(real).toBeInstanceOf(ContractFunctionZeroDataError)
    expect(faked).toBeInstanceOf(ContractFunctionZeroDataError)
    for (const blockNumber of priced) {
      const [real, faked] = await both((c) =>
        c.readContract({
          address: vault,
          abi: erc4626Abi,
          functionName: "convertToAssets",
          args: [parseEther("1")],
          blockNumber,
        }),
      )
      expect(faked).toBe(real)
    }
  })

  it("prices at a fresh feed's answer, and refuses a stale one", async () => {
    const [real, faked] = await both((c) => readAssetUsd(c, { kind: "chainlink", feed }, 18))
    expect(faked).toEqual(real)
    const [realStale, fakedStale] = await both((c) =>
      readAssetUsd(c, { kind: "chainlink", feed: staleFeed }, 18).catch(
        (e: { code: string }) => e.code,
      ),
    )
    expect([realStale, fakedStale]).toEqual(["move.priceUnread", "move.priceUnread"])
  })

  it("finds no sweep emitter in a plain transfer", async () => {
    const [tx] = transfers
    const fakeTx = (await readTokenTransfers(fake.client, [token], "to", [SIPA], 0n, fake.head))[0]!
      .txHash
    expect(await readSweepEmitters(chain, tx!, 0n)).toEqual([])
    expect(await readSweepEmitters(fake.client, fakeTx, 0n)).toEqual([])
  })
})
