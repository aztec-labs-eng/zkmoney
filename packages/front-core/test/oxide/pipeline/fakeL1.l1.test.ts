// @vitest-environment node
/**
 * The fake L1 the pipeline suites run on, held to a real EVM: each read the pipeline makes, sent
 * through the sdk to an L1 sim (@obsidion/l1-sim) with the real per-type SIPA contracts and to the
 * fake built from the same inputs, answers the same, and the world derives a verified address where
 * the real verified factory puts it. The intent factory has no bytecode to deploy, so the fake's
 * intent-factory shape has no contract test here. The portal's `Deposit` log and `TX_AMOUNT_CAP` need
 * the rollup stack, which the sim does not run; the SIPA rows e2e reads them on the light node.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { deployMulticall3 } from "@aztec-labs/ethereum/contracts"
import { startL1Sim } from "@obsidion/l1-sim"
import { createLogger } from "@aztec-labs/foundation/log"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { VerifiedOxidePortalAbi } from "@oxide/l1-contracts/abis/VerifiedOxidePortal.js"
import { OxidePortalEventsAbi } from "@oxide/l1-contracts/events.js"
import {
  BaseError,
  ContractFunctionZeroDataError,
  createPublicClient,
  createWalletClient,
  erc20Abi,
  erc4626Abi,
  getAbiItem,
  http,
  keccak256,
  pad,
  parseEther,
  toBytes,
  zeroAddress,
  type Abi,
  type AbiEvent,
  type Address,
  type PublicClient,
  type WalletClient,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  addForwardingTableRow,
  defaultForwardingTableFees,
  deployAddPasskeySIPAFactory,
  deployContract,
  deployDepositSIPAFactory,
  deployForwardingTable,
  deployMockPortal,
  deployNameRegistry,
  deployRegistrationSIPAFactory,
  type SIPAFactories,
} from "@obsidion/l1-contracts/deploy/index.js"
import {
  ISIPAFactoryAbi,
  MintableTokenAbi,
  MintableTokenBytecode,
  VerifiedDepositSIPAFactoryAbi,
  VerifiedDepositSIPAFactoryBytecode,
} from "@obsidion/l1-contracts/artifacts.js"
import { readForwardingTableRow } from "@obsidion/l1-contracts/forwarding_table.js"
import { SipaIntent } from "@obsidion/l1-contracts/intent_sipa.js"
import { predictSIPA, readSIPAImplementation } from "@obsidion/l1-contracts/sipa_factory.js"
import { MockSUsdsAbi, MockSUsdsBytecode } from "@obsidion/l1-contracts/abis/MockSUsds.js"
import type { SipaGeneration } from "@obsidion/core/types"
import {
  readAddPasskeySIPAImplementation,
  readBlessedImplementations,
  readDepositSIPAImplementation,
  readRegistrationSIPAImplementation,
  readSipaCloneArgs,
  readSipaCloneImplementation,
  readSipaHoldingsAtHead,
  readSipaIntent,
  readSipaPortalTerms,
  readSweepEmitters,
  prepareVerifiedSipa,
  readTokenTransfers,
  sipaRowKey,
} from "@obsidion/sdk"
import { FakeL1 } from "./fakeL1"
import { deriveSipa, RECIPIENT, RECOVERY_ACCOUNT, salt } from "./world"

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
let factories: SIPAFactories
let generation: SipaGeneration
let table: Address
/** The verified set: its own table, with one row for the verified factory. */
let verified: SipaGeneration & { depositSIPAFactory: Address; forwardingTable: Address }
let portal: Address
/** A deposit SIPA with code. */
let clone: Address
let vault: Address
/** The vault's blocks before and after its share price rose. */
let priced: [bigint, bigint]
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
  table = await deployForwardingTable(wallet, chain, {
    owner: deployer.address,
    rollupVersion: 7n,
    beneficiary: deployer.address,
    rows: [],
  })
  // The registration and add-passkey implementations only refuse zero addresses; the deployer
  // stands in for the two targets this chain has no contract for.
  const targets = {
    accountFactory: deployer.address,
    nameRegistry,
    namePortal: deployer.address,
    forwardingTable: table,
  }
  factories = {
    depositSIPAFactory: await deployDepositSIPAFactory(wallet, chain, table),
    registrationSIPAFactory: await deployRegistrationSIPAFactory(wallet, chain, targets),
    addPasskeySIPAFactory: await deployAddPasskeySIPAFactory(wallet, chain, targets),
  }
  generation = { ...factories, forwardingTable: table }
  const fees = defaultForwardingTableFees(factories)
  await addForwardingTableRow(wallet, chain, table, { token, portal, factories: fees })
  const verifiedTable = await deployForwardingTable(wallet, chain, {
    owner: deployer.address,
    rollupVersion: 7n,
    beneficiary: deployer.address,
    rows: [],
  })
  verified = {
    depositSIPAFactory: await deployContract(
      wallet,
      chain,
      VerifiedDepositSIPAFactoryAbi,
      VerifiedDepositSIPAFactoryBytecode,
      [verifiedTable],
    ),
    forwardingTable: verifiedTable,
  }
  const verifiedFees = defaultForwardingTableFees({
    depositSIPAFactory: verified.depositSIPAFactory,
  })
  await addForwardingTableRow(wallet, chain, verifiedTable, {
    token,
    portal,
    factories: verifiedFees,
  })
  const cloneArgs = {
    intentHash: keccak256(toBytes("fake-l1-clone")),
    recoveryCommitment: pad("0x1234", { size: 32 }),
    resweepable: true,
  }
  clone = await predictSIPA(chain, factories.depositSIPAFactory, cloneArgs)
  await send(
    await wallet.writeContract({
      account: deployer,
      chain: foundry,
      address: factories.depositSIPAFactory,
      abi: ISIPAFactoryAbi,
      functionName: "deploySIPA",
      args: [cloneArgs.intentHash, cloneArgs.recoveryCommitment, cloneArgs.resweepable],
    }),
  )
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

  // The fake, built from the same inputs. Each factory's implementation is the one it deployed.
  fake = new FakeL1({ portals: [portal] })
  fake.head = await chain.getBlockNumber()
  fake.token(token, "DAI", 18)
  for (const factory of Object.values(factories)) {
    const state = fake.contract(factory, "typed-factory")
    state.implementation = await readSIPAImplementation(chain, factory)
    state.table = table
  }
  const fakeTable = fake.contract(table, "typed-table")
  for (const { sipaFactory, ...rest } of fees)
    fakeTable.row(token, sipaFactory, { portal, beneficiary: deployer.address, ...rest })
  const verifiedFactory = fake.contract(verified.depositSIPAFactory, "typed-factory")
  verifiedFactory.implementation = await readSIPAImplementation(chain, verified.depositSIPAFactory)
  verifiedFactory.table = verified.forwardingTable
  const fakeVerifiedTable = fake.contract(verified.forwardingTable, "typed-table")
  for (const { sipaFactory, ...rest } of verifiedFees)
    fakeVerifiedTable.row(token, sipaFactory, { portal, beneficiary: deployer.address, ...rest })
  fake.clone(clone, {
    ...cloneArgs,
    implementation: await readSIPAImplementation(chain, factories.depositSIPAFactory),
    forwardingTable: table,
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
  it("answers each factory's implementation as the factory does", async () => {
    const reads: ((c: PublicClient) => Promise<unknown>)[] = [
      (client) => readDepositSIPAImplementation(client, generation),
      (client) => readRegistrationSIPAImplementation(client, generation),
      (client) => readAddPasskeySIPAImplementation(client, generation),
      (client) => readBlessedImplementations(client, generation, SipaIntent.AddPasskey, 0n),
      (client) => readDepositSIPAImplementation(client, verified),
    ]
    for (const read of reads) {
      const [real, faked] = await both(read)
      expect(faked).toEqual(real)
    }
  })

  it("tells a factory's clone from an address without one, and reads the clone's arguments", async () => {
    expect(await readSipaIntent(chain, generation, clone)).toBe(SipaIntent.Deposit)
    expect(await readSipaIntent(chain, generation, SIPA)).toBe(SipaIntent.None)
    for (const address of [clone, SIPA]) {
      const [realIntent, fakedIntent] = await both((c) => readSipaIntent(c, generation, address))
      expect(fakedIntent).toBe(realIntent)
      const [realImpl, fakedImpl] = await both((c) =>
        readSipaCloneImplementation(c, generation, address),
      )
      expect(fakedImpl).toBe(realImpl)
    }
    const [real, faked] = await both((c) => readSipaCloneArgs(c, generation, clone))
    expect(faked).toEqual(real)
  })

  it("answers the table's row of each factory, and refuses a token or factory it does not list", async () => {
    for (const intent of [
      SipaIntent.Deposit,
      SipaIntent.Registration,
      SipaIntent.AddPasskey,
    ] as const) {
      const key = sipaRowKey(generation, intent)
      const [real, faked] = await both((c) => readForwardingTableRow(c, table, token, key))
      expect(faked).toEqual(real)
    }
    const key = sipaRowKey(verified, SipaIntent.Deposit)
    const [real, faked] = await both((c) =>
      readForwardingTableRow(c, verified.forwardingTable, token, key),
    )
    expect(real?.portal.toLowerCase()).toBe(portal.toLowerCase())
    expect(faked).toEqual(real)
    for (const [rowToken, key] of [
      [UNLISTED, factories.depositSIPAFactory],
      [token, UNLISTED],
    ] as const) {
      const [real, faked] = await both((c) => readForwardingTableRow(c, table, rowToken, key))
      expect(real).toBeUndefined()
      expect(faked).toBeUndefined()
    }
  })

  it("derives a verified address where the verified factory predicts it", async () => {
    const s = salt(1)
    const predicted = await prepareVerifiedSipa(chain, {
      factory: verified.depositSIPAFactory,
      user: RECIPIENT,
      salt: s,
      recoveryAccount: EthAddress.fromString(RECOVERY_ACCOUNT),
    })
    const derived = await deriveSipa(s, {
      perTypeFactory: verified.depositSIPAFactory,
      implementation: await readSIPAImplementation(chain, verified.depositSIPAFactory),
    })

    expect(derived.address).toBe(predicted.sipa.toLowerCase())
  })

  it("logs a verified portal's deposit as a plain portal's", () => {
    const shape = (abi: Abi) =>
      (getAbiItem({ abi, name: "Deposit" }) as AbiEvent).inputs.map(({ name, type, indexed }) => ({
        name,
        type,
        indexed,
      }))
    expect(shape(VerifiedOxidePortalAbi)).toEqual(shape(OxidePortalEventsAbi))
  })

  it("fails the portal terms where the portal has no cap", async () => {
    const route = { forwardingTable: table, token, rowKey: factories.depositSIPAFactory }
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

  it("finds no sweep emitter in a plain transfer", async () => {
    const [tx] = transfers
    const fakeTx = (await readTokenTransfers(fake.client, [token], "to", [SIPA], 0n, fake.head))[0]!
      .txHash
    expect(await readSweepEmitters(chain, tx!, 0n)).toEqual([])
    expect(await readSweepEmitters(fake.client, fakeTx, 0n)).toEqual([])
  })
})
