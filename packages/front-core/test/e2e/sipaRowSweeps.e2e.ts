/**
 * One pre-broadcast sweeps every row of the sandbox's table (DAI, the fee token, sUSDS and WETH): the running
 * relayer sweeps each token sent to the address with no further broadcast, and the deposit sync claims each sweep on
 * its own row's L2 token, on this device and on a fresh one. A table repoint derives a new address, and the address
 * published under the earlier table still sweeps through it.
 *
 * Requires `pnpm sandbox:up` from this branch (config service, oxide-relayer). Run:
 *   pnpm --dir packages/front-core test:e2e:sipa-rows
 * The two rows' sweeps ride one pair call beside one event. The broadcast also rides a ClaimFPC open rail, as the
 * wallet sends it, within the rail's batch caps and for one subscription use. `SIPA_ROWS_PROFILE=1` proves the one-row
 * and two-row batches on a proving PXE and logs gates, proving time and gas.
 */
import { deriveMasterNullifierHidingSecretKey } from "@aztec-labs/stdlib/keys"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  BatchCall,
  Contract,
  type ContractFunctionInteraction,
} from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { SipaIntent } from "@obsidion/l1-contracts/intent_sipa.js"
import {
  DEPOSIT_SWEEP_GAS_CEILING,
  addForwardingTableRow,
  deployDepositSIPAFactory,
  deployForwardingTable,
  setSweepGasCeiling,
} from "@obsidion/l1-contracts/deploy/index.js"
import { MockSUsdsAbi } from "@obsidion/l1-contracts/abis/MockSUsds.js"
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  createPublicClient,
  createWalletClient,
  erc20Abi,
  http,
  keccak256,
  parseAbi,
  toBytes,
  type Address,
  type PublicClient,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { CLAIM_FPC_MAX_BATCH_DA_GAS, CLAIM_FPC_MAX_BATCH_L2_GAS } from "@obsidion/core/constants"
import {
  pinnedOxideDeployment,
  type OxideDeployment,
  type OxideDeploymentTable,
} from "@obsidion/core/oxide"
import type { SipaGeneration } from "@obsidion/core/types"
import {
  BroadcasterContract,
  DEFAULT_CONTRACTS,
  EcdsaK256AlphaAuthProvider,
  OxideTokenContract,
  SipaSelfResolver,
  assertSubsidySweepsSipa,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaSweepBroadcasts,
  claimFpcSponsoredFee,
  ensureContractRegisteredInPXE,
  epochDay,
  getBroadcasterArtifact,
  readDeploymentTable,
  sipaFactoryOf,
  type SelfResolvedSipa,
  type SipaSweepRoute,
} from "@obsidion/sdk"
import { readSweepEvents } from "../../../sdk/test/utils/oxide/sipaSweeps.js"
import { shareStackTokenImmutables } from "../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import {
  setupAdditionalPXE,
  setupTest,
  type TestSetupResult,
} from "../../../sdk/test/utils/helper.js"
import {
  TEST_RAIL_REGISTERED,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
} from "../../../sdk/test/utils/claimFpc/claimFpcFixture.js"
import { getChainTimestamp } from "../../../sdk/test/utils/index.js"
import { sipaSweepRoutes } from "../../src/oxide/sipaSweepRoutes"
import { claimSipaDeposits, type SipaClaimDeps } from "../../src/oxide/sipaClaim"
import { scanSipaDeposits, type SipaScanDeps } from "../../src/oxide/sipaScan"
import { sipaRows, type SipaRow } from "../../src/oxide/sipaRows"
import { deriveStealthKey } from "../../src/oxide/oxideAccountKeys"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { createSipaDeposits } from "../../src/engine/deposits/sipaDeposits"

const MANIFEST_URL = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
const L1_RPC_URL = process.env.L1_RPC_URL ?? "http://localhost:8545"
/** Anvil account 0: the sandbox deployer, owner of the factory, the test tokens and the mock sUSDS. */
const DEPLOYER_KEY =
  (process.env.L1_PRIVATE_KEY as `0x${string}` | undefined) ??
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const SWEEP_WAIT_MS = 5 * 60_000
/** How long a swept deposit may take to settle L2-side and be claimed by the sync. */
const CLAIM_WAIT_MS = 5 * 60_000
const CHAIN_ID = 31337
const MINT_ABI = parseAbi(["function mint(address to, uint256 amount)"])
const WETH_ABI = parseAbi(["function deposit() payable"])

const deployer = privateKeyToAccount(DEPLOYER_KEY)
const l1 = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) }) as PublicClient
const l1Wallet = createWalletClient({
  account: deployer,
  chain: foundry,
  transport: http(L1_RPC_URL),
})

async function confirm(hash: `0x${string}`): Promise<void> {
  const receipt = await l1.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success") throw new Error(`L1 tx ${hash} reverted`)
}

const balanceOf = (token: string, holder: string) =>
  l1.readContract({
    address: token as Address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [holder as Address],
  })

/**
 * Send `amount` of a row's token to `to`: the test token is minted, sUSDS is a deposit of minted USDS, and WETH is
 * the deployer's ETH, wrapped.
 */
async function fund(token: string, to: Address, amount: bigint): Promise<void> {
  const usds = await l1
    .readContract({ address: token as Address, abi: MockSUsdsAbi, functionName: "USDS" })
    // The test token has no USDS(), so the call reverts or returns no data: the token is not sUSDS.
    .catch((error: unknown) => {
      const notSusds =
        error instanceof BaseError &&
        error.walk(
          (e) =>
            e instanceof ContractFunctionRevertedError ||
            e instanceof ContractFunctionZeroDataError,
        )
      if (notSusds) return undefined
      throw error
    })
  if (!usds) {
    const erc20 = { address: token as Address, abi: erc20Abi } as const
    if ((await l1.readContract({ ...erc20, functionName: "symbol" })) === "WETH") {
      await confirm(
        await l1Wallet.writeContract({
          address: token as Address,
          abi: WETH_ABI,
          functionName: "deposit",
          value: amount,
        }),
      )
      await confirm(
        await l1Wallet.writeContract({ ...erc20, functionName: "transfer", args: [to, amount] }),
      )
      return
    }
    await confirm(
      await l1Wallet.writeContract({
        address: token as Address,
        abi: MINT_ABI,
        functionName: "mint",
        args: [to, amount],
      }),
    )
    return
  }
  const assets = (await l1.readContract({
    address: token as Address,
    abi: MockSUsdsAbi,
    functionName: "convertToAssets",
    args: [amount],
  })) as bigint
  await confirm(
    await l1Wallet.writeContract({
      address: usds as Address,
      abi: MINT_ABI,
      functionName: "mint",
      args: [deployer.address, assets],
    }),
  )
  await confirm(
    await l1Wallet.writeContract({
      address: usds as Address,
      abi: erc20Abi,
      functionName: "approve",
      args: [token as Address, assets],
    }),
  )
  await confirm(
    await l1Wallet.writeContract({
      address: token as Address,
      abi: MockSUsdsAbi,
      functionName: "deposit",
      args: [assets, to],
    }),
  )
}

/** Resolves once the relayer emptied `sipa` of every token in `tokens`, with the sweeps it ran. */
async function swept(sipa: Address, tokens: string[], fromBlock: bigint) {
  const deadline = Date.now() + SWEEP_WAIT_MS
  for (;;) {
    const balances = await Promise.all(tokens.map((token) => balanceOf(token, sipa)))
    const sweeps = await readSweepEvents(l1, sipa, fromBlock)
    if (balances.every((balance) => balance === 0n) && sweeps.length >= tokens.length) return sweeps
    if (Date.now() > deadline) {
      throw new Error(
        `SIPA ${sipa} not swept: balances ${balances.join(", ")}, ${sweeps.length} sweep(s)`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 3_000))
  }
}

/** What the device's scan and claim tasks read, for one recipient. */
type SyncDeps = Omit<SipaScanDeps, "discover" | "store"> &
  Pick<SipaClaimDeps, "node" | "tokenServiceFor" | "wallet"> & {
    store: SipaScanDeps["store"] & SipaClaimDeps["store"]
  }

/** The scan task's pass, then the claim task's. */
async function syncSipaDeposits(deps: SyncDeps) {
  await scanSipaDeposits({ ...deps, discover: true })
  await claimSipaDeposits(deps)
}

/** A device's deposit records and its database, in memory. */
function memoryStore(): Pick<SyncDeps, "store" | "db"> {
  const db = openDatabase(memoryBackend())
  return { db, store: createSipaDeposits({ db, account: true, now: () => Date.now() }) }
}

type TestWallet = TestSetupResult["wallet"]

describe("a SIPA broadcast sweeps every row of its table", () => {
  let setup: TestSetupResult
  let deployment: OxideDeployment
  let table: OxideDeploymentTable
  let resolver: SipaSelfResolver
  let recipient: AztecAddress
  let recipientKeys: { secret: Fr; salt: Fr }
  let stealth: ReturnType<typeof deriveStealthKey>
  let day: number
  const bound = new Map<
    TestWallet,
    { broadcaster: BroadcasterContract; tokens: Map<string, OxideTokenContract> }
  >()

  const sipaFactory = () => sipaFactoryOf(deployment.sipaGeneration!, SipaIntent.Deposit)
  const nonce = () => 1_000 + Math.floor(Math.random() * 100_000)

  const resolve = (
    generation: SipaGeneration = deployment.sipaGeneration!,
    user = recipient,
    at = nonce(),
  ) =>
    resolver.resolveAddress({
      protocol: "account",
      user,
      recoveryAccount: deployer.address,
      day,
      nonce: at,
      publicClient: l1,
      generation,
      rollupVersion: BigInt(deployment.rollupVersion),
    })

  /** The deployment's Broadcaster and row tokens, registered in `wallet`'s PXE. */
  async function contractsOf(wallet: TestWallet) {
    let known = bound.get(wallet)
    if (!known) {
      const address = AztecAddress.fromStringUnsafe(deployment.bridges[0]!.tuple.l2Broadcaster!)
      const artifact = await getBroadcasterArtifact()
      const instance = await setup.node.getContract(address)
      if (!instance) throw new Error(`No Broadcaster at ${address}`)
      await wallet.registerContract(instance, artifact)
      known = {
        broadcaster: BroadcasterContract.at(address, artifact, wallet as never),
        tokens: new Map(),
      }
      bound.set(wallet, known)
    }
    return known
  }

  async function notifier(wallet: TestWallet, l2Token: string): Promise<OxideTokenContract> {
    const { tokens } = await contractsOf(wallet)
    const known = tokens.get(l2Token)
    if (known) return known
    const address = AztecAddress.fromStringUnsafe(l2Token)
    const artifact = await setup.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.oxideToken,
      address,
    )
    await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, address, async () => artifact)
    const token = OxideTokenContract.at(address, artifact, wallet as never)
    tokens.set(l2Token, token)
    return token
  }

  /** The calls the wallet's broadcast carries for `sipa` over `routes`, checked against every row's subsidy. */
  async function broadcastCalls(
    sipa: SelfResolvedSipa,
    routes: SipaSweepRoute[],
    wallet: TestWallet = setup.wallet,
    to = recipient,
    factory = sipaFactory(),
  ): Promise<ContractFunctionInteraction[]> {
    if ("recoveryAddress" in sipa.sipaArgs) throw new Error("A legacy SIPA in a v6 sandbox")
    await assertSubsidySweepsSipa(l1, {
      routes,
      sipaFactory: factory,
      intent: SipaIntent.Deposit,
      deployArgs: sipa.sipaArgs,
      intentData: sipa.intent.intentData,
      sipa: sipa.sipaAddress,
    })
    // The event rides the pinned bridge's token, as the wallet sends it.
    const token = await notifier(wallet, deployment.bridges[0]!.l2Token)
    const { broadcaster } = await contractsOf(wallet)
    return buildSipaSweepBroadcasts(token, broadcaster, {
      recipient: to,
      sharedSecretSalt: sipa.resolution.messageSecret,
      resweepable: sipa.sipaArgs.resweepable,
      intentHash: sipa.intent.intentHash,
      sipa: sipa.sipaAddress,
      deployed: false,
      sipaFactory: factory,
      intent: SipaIntent.Deposit,
      deployArgs: sipa.sipaArgs,
      intentData: sipa.intent.intentData,
      proofs: sipa.intent.proofs,
      operationExecutor: deployment.bridges[0]!.tuple.operationExecutor as Address,
      chainId: BigInt(CHAIN_ID),
      routes,
    })
  }

  async function publish(calls: ContractFunctionInteraction[]): Promise<void> {
    await new BatchCall(setup.wallet as never, calls).send({
      from: setup.accounts[0]!.getAddress(),
      fee: { paymentMethod: setup.sponsoredFeePaymentMethod },
    })
  }

  /** One row against two; two rows' sweeps ride one pair call. */
  const shapes = (): [string, SipaSweepRoute[]][] => {
    const two = sipaSweepRoutes(table, CHAIN_ID, "deposit")
    return [
      ["notify + 1 op", two.slice(0, 1)],
      ["notify + pair of 2 ops", two],
    ]
  }

  beforeAll(async () => {
    const response = await fetch(MANIFEST_URL)
    if (!response.ok) throw new Error(`Sandbox manifest ${MANIFEST_URL}: HTTP ${response.status}`)
    const manifest = (await response.json()) as { deployments: { bridges: { portal: string }[] }[] }
    const portal = manifest.deployments.at(-1)!.bridges[0]!.portal
    deployment = pinnedOxideDeployment(manifest, { portal }).deployment
    table = await readDeploymentTable(l1, deployment)
    expect(table.rows.length).toBeGreaterThanOrEqual(2)
    // As the wallet does: a token's immutables come off its portal, and every token call reads them.
    shareStackTokenImmutables(l1, ...deployment.bridges)

    setup = await setupTest()
    recipientKeys = { secret: Fr.random(), salt: Fr.random() }
    const user = await setup.wallet.createSchnorrAccount(recipientKeys.secret, recipientKeys.salt)
    recipient = (await user.getCompleteAddress()).address
    stealth = deriveStealthKey(Fr.random())
    resolver = new SipaSelfResolver({
      stealthScalar: stealth.scalar,
      selfSipaKey: Fr.random(),
    })
    day = epochDay(await getChainTimestamp(setup.node))
  }, 900_000)

  afterAll(async () => {
    await setup?.wallet.stop?.()
  })

  it("the relayer sweeps both rows' tokens sent to a freshly published address", async () => {
    const routes = sipaSweepRoutes(table, CHAIN_ID, "deposit")
    expect(routes.map((route) => route.token.toLowerCase())).toEqual(
      table.rows.map((row) => row.bridge.underlying.toLowerCase()),
    )
    const sipa = await resolve()
    const fromBlock = await l1.getBlockNumber()
    await publish(await broadcastCalls(sipa, routes))

    // Funded only after the broadcast mined: nothing but the pre-broadcast tells the relayer about the address.
    for (const route of routes) await fund(route.token, sipa.sipaAddress, 10n ** 18n)
    const sweeps = await swept(
      sipa.sipaAddress,
      routes.map((route) => route.token),
      fromBlock,
    )
    console.log(
      `[sipa-rows] ${sipa.sipaAddress} swept ${sweeps.length}x: ${sweeps
        .map((sweep) => `${sweep.amount}@${sweep.txHash}`)
        .join(", ")}`,
    )
    expect(sweeps).toHaveLength(routes.length)
  })

  /** The wallet's deposit sync over `wallet`, claiming each sweep on its row's L2 token through that wallet. */
  async function syncDeps(
    wallet: TestWallet,
    device: Pick<SyncDeps, "store" | "db">,
    rows: SipaRow[],
    fromBlock: bigint,
  ): Promise<SyncDeps> {
    // The PXE reads events and stores deposits only on tokens it knows.
    for (const row of rows) await notifier(wallet, row.l2Token)
    return {
      now: () => Date.now(),
      publicClient: l1,
      node: setup.node as never,
      masterNullifierHidingKey: deriveMasterNullifierHidingSecretKey(recipientKeys.secret),
      wallet: wallet as never,
      networkId: wallet.networkId,
      tokenServiceFor: async (l2Token) => {
        const token = await notifier(wallet, l2Token)
        // As the wallet's token service does: every token function reads the stored immutables.
        await wallet.ensureTokenImmutablesStored(setup.contractService, token.address)
        return {
          getTokenContract: async () => token as never,
          storeSweptDeposit: async (p) => {
            await token.methods
              .store_deposit(new Fr(p.inboxIndex), p.amount, p.recipient, p.sharedSecretSalt)
              .simulate({ from: p.recipient })
          },
        }
      },
      ...device,
      tuple: deployment.bridges[0]!.tuple,
      recipient,
      stealthPublicKey: stealth.publicKey,
      recoveryAccount: deployer.address,
      rows,
      l1ChainId: CHAIN_ID,
      historyStartBlock: async () => fromBlock,
      txAmountCap: (row) =>
        l1.readContract({
          address: row.portal,
          abi: OxidePortalAbi,
          functionName: "TX_AMOUNT_CAP",
        }),
    }
  }

  /** Sync until every sweep of `sipa` is claimed, then the record. */
  async function claimAll(deps: SyncDeps, sipa: Address, sweeps: number) {
    const deadline = Date.now() + CLAIM_WAIT_MS
    for (;;) {
      await syncSipaDeposits(deps)
      const record = await deps.store.get(sipa)
      if (record?.claimedInboxIndexes?.length === sweeps) return record
      if (Date.now() > deadline) {
        throw new Error(`${sipa}: ${record?.claimedInboxIndexes?.length ?? 0} of ${sweeps} claimed`)
      }
      await new Promise((resolve) => setTimeout(resolve, 5_000))
    }
  }

  it("claims each row's sweep on its own L2 token, and a fresh device rebuilds both", async () => {
    // A recipient of its own: the sync claims every SIPA of its recipient, other tests' included.
    recipientKeys = { secret: Fr.random(), salt: Fr.random() }
    const user = await setup.wallet.createSchnorrAccount(recipientKeys.secret, recipientKeys.salt)
    recipient = (await user.getCompleteAddress()).address
    const routes = sipaSweepRoutes(table, CHAIN_ID, "deposit")
    const rows = await sipaRows(table, CHAIN_ID, async (token) => ({
      symbol: await l1.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
      decimals: await l1.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    }))
    const sipa = await resolve()
    const fromBlock = await l1.getBlockNumber()
    await publish(await broadcastCalls(sipa, routes))
    const sent = 10n ** 18n
    for (const route of routes) await fund(route.token, sipa.sipaAddress, sent)
    await swept(
      sipa.sipaAddress,
      routes.map((route) => route.token),
      fromBlock,
    )

    const balances = (wallet: TestWallet) =>
      Promise.all(
        rows.map(async (row) => {
          const token = await notifier(wallet, row.l2Token)
          const { result } = (await token.methods
            .balance_of(recipient)
            .simulate({ from: recipient })) as { result: bigint }
          return BigInt(result.toString())
        }),
      )
    const before = await balances(setup.wallet)
    const record = await claimAll(
      await syncDeps(setup.wallet, memoryStore(), rows, fromBlock),
      sipa.sipaAddress,
      rows.length,
    )
    const credited = rows.map((row) =>
      record.sweeps!.find((sweep) => sweep.portal?.toLowerCase() === row.portal.toLowerCase()),
    )
    for (const [i, row] of rows.entries()) {
      const sweep = credited[i]!
      // Each row's own fee came off what was sent to it, in its own token.
      const fee = table.rows[i]!.intents.deposit!
      expect(sweep).toMatchObject({
        l2Token: row.l2Token,
        tokenSymbol: row.token.symbol,
        tokenDecimals: row.token.decimals,
        fee: (fee.sweepTip + fee.beneficiaryFee).toString(),
      })
      expect(BigInt(sweep.netAmount)).toBeLessThanOrEqual(sent - fee.sweepTip - fee.beneficiaryFee)
    }
    console.log(
      `[sipa-rows] ${sipa.sipaAddress} credited ${credited
        .map((s) => `${s!.netAmount} ${s!.tokenSymbol} (fee ${s!.fee})`)
        .join(", ")}`,
    )
    const after = await balances(setup.wallet)
    after.forEach((balance, i) => expect(balance - before[i]!).toBe(BigInt(credited[i]!.netAmount)))

    // A fresh device: another PXE holding only the account's keys, and no records.
    const fresh = await setupAdditionalPXE(setup)
    try {
      await fresh.wallet.createSchnorrAccount(recipientKeys.secret, recipientKeys.salt)
      await fresh.wallet.registerSender(setup.accounts[0]!.getAddress())
      const rebuilt = await claimAll(
        await syncDeps(fresh.wallet, memoryStore(), rows, fromBlock),
        sipa.sipaAddress,
        rows.length,
      )
      expect(rebuilt.sweeps!.map((s) => [s.portal, s.tokenSymbol, s.netAmount])).toEqual(
        record.sweeps!.map((s) => [s.portal, s.tokenSymbol, s.netAmount]),
      )
    } finally {
      await fresh.wallet.stop?.()
    }
  })

  it("a repointed table derives a new address, and the earlier table's address still sweeps", async () => {
    const routes = sipaSweepRoutes(table, CHAIN_ID, "deposit")
    const at = nonce()
    const before = await resolve(undefined, recipient, at)
    await publish(await broadcastCalls(before, routes))

    // The repoint: a new table with the same rows, and a deposit factory pinned to it that each row's subsidy lists.
    const repointed = await deployForwardingTable(l1Wallet as never, l1 as never, {
      owner: deployer.address,
      rollupVersion: BigInt(deployment.rollupVersion),
      beneficiary: table.beneficiary as Address,
      rows: [],
    })
    const factory = await deployDepositSIPAFactory(l1Wallet as never, l1 as never, repointed)
    for (const row of table.rows) {
      const terms = row.intents.deposit!
      await addForwardingTableRow(l1Wallet as never, l1 as never, repointed, {
        token: row.bridge.underlying as Address,
        portal: row.bridge.portal as Address,
        factories: [
          { sipaFactory: factory, beneficiaryFee: terms.beneficiaryFee, sweepTip: terms.sweepTip },
        ],
      })
    }
    for (const subsidy of new Set(routes.map((route) => route.depositSubsidy.toLowerCase()))) {
      await setSweepGasCeiling(l1Wallet as never, l1 as never, subsidy as Address, {
        sipaFactory: factory,
        gas: DEPOSIT_SWEEP_GAS_CEILING,
      })
    }
    const generation: SipaGeneration = {
      ...deployment.sipaGeneration!,
      depositSIPAFactory: factory,
      forwardingTable: repointed,
    }
    const after = await resolve(generation, recipient, at)
    expect(after.sipaAddress.toLowerCase()).not.toBe(before.sipaAddress.toLowerCase())

    // The new address sweeps through the new table's rows, read the way the wallet reads a SIPA's own table.
    const repointedTable = await readDeploymentTable(l1, {
      ...deployment,
      forwardingTable: repointed,
      sipaGeneration: generation,
    })
    await publish(
      await broadcastCalls(
        after,
        sipaSweepRoutes(repointedTable, CHAIN_ID, "deposit"),
        setup.wallet,
        recipient,
        factory,
      ),
    )

    const fromBlock = await l1.getBlockNumber()
    const [first] = routes
    await fund(first!.token, before.sipaAddress, 10n ** 18n)
    await fund(first!.token, after.sipaAddress, 10n ** 18n)
    const [old, fresh] = await Promise.all([
      swept(before.sipaAddress, [first!.token], fromBlock),
      swept(after.sipaAddress, [first!.token], fromBlock),
    ])
    expect(old).toHaveLength(1)
    expect(fresh).toHaveLength(1)
  })

  it("a ClaimFPC open rail sponsors the two-row broadcast within its caps, for one use per tx", async () => {
    const { wallet, accounts, sponsoredFeePaymentMethod } = setup
    const maxTx = 4
    const fixture = await setupClaimFPC(
      wallet,
      accounts[0]!,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx })]),
    )
    const rail = fixtureRail(fixture, TEST_RAIL_REGISTERED)
    const user = (
      await wallet.createObsidionAccount(
        Fr.random(),
        new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer()),
      )
    ).getAddress()
    const { witness } = await makeNameClaimWitness(
      user,
      toBytes(keccak256(toBytes(user.toString()))),
      generatePrivateKey(),
    )
    const common = {
      fpcAddress: fixture.fpcAddress,
      fpcArtifact: fixture.fpcArtifact,
      railId: rail.railId,
      policy: rail.policy,
      user,
      classWitnesses: [],
    }
    const innerCalls = async (routes: SipaSweepRoute[]) =>
      (
        await Promise.all(
          (
            await broadcastCalls(await resolve(undefined, user), routes, wallet, user)
          ).map((call) => call.request()),
        )
      ).flatMap((request) => request.calls)
    const sendOptions = (calls: Awaited<ReturnType<typeof innerCalls>>) => ({
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [user],
      fee: claimFpcSponsoredFee(rail.policy, calls),
    })
    const uses = async () =>
      Number(
        (
          (await Contract.at(fixture.fpcAddress, fixture.fpcArtifact, wallet as never).methods
            .get_subscription_uses!(user, rail.railId).simulate({ from: user })) as {
            result: bigint
          }
        ).result,
      )

    // The first broadcast subscribes, as a first Receive does.
    const [, two] = shapes()
    const first = await innerCalls(two[1])
    await wallet.sendTx(
      await buildClaimSubscribePayload({
        ...common,
        innerCalls: first,
        gate: nameClaimGate(witness),
      }),
      sendOptions(first),
    )
    expect(await uses()).toBe(maxTx - 1)

    for (const [label, routes] of shapes()) {
      const calls = await innerCalls(routes)
      const payload = await buildClaimSponsorPayload({ ...common, innerCalls: calls })
      const { gasUsed } = await wallet.simulateTx(payload, sendOptions(calls))
      console.log(
        `[sipa-rows-claimfpc] sponsor[${label}]: l2Gas ${gasUsed.totalGas.l2Gas} of ${CLAIM_FPC_MAX_BATCH_L2_GAS}, ` +
          `daGas ${gasUsed.totalGas.daGas} of ${CLAIM_FPC_MAX_BATCH_DA_GAS}`,
      )
      expect(gasUsed.totalGas.l2Gas).toBeLessThanOrEqual(CLAIM_FPC_MAX_BATCH_L2_GAS)
      expect(gasUsed.totalGas.daGas).toBeLessThanOrEqual(CLAIM_FPC_MAX_BATCH_DA_GAS)
    }
    const calls = await innerCalls(two[1])
    await wallet.sendTx(
      await buildClaimSponsorPayload({ ...common, innerCalls: calls }),
      sendOptions(calls),
    )
    expect(await uses()).toBe(maxTx - 2)
  })

  it.runIf(process.env.SIPA_ROWS_PROFILE === "1")(
    "profiles one row against two: gates, proving time and gas",
    async () => {
      const prover = await setupAdditionalPXE(setup, undefined, { proverEnabled: true })
      const from = prover.accounts[0]!.getAddress()
      for (const [label, routes] of shapes()) {
        const sipa = await resolve()
        const payload = await new BatchCall(
          prover.wallet as never,
          await broadcastCalls(sipa, routes, prover.wallet),
        ).request()
        const { gasUsed } = await prover.wallet.simulateTx(payload, { from })
        const started = Date.now()
        const profile = await prover.wallet.profileTx(payload, {
          from,
          profileMode: "full",
          skipProofGeneration: false,
        })
        const gates = profile.executionSteps.reduce((sum, step) => sum + (step.gateCount ?? 0), 0)
        console.log(
          `[sipa-rows-profile] ${label}: gates ${gates}, proving ${Math.round(
            profile.stats.timings.proving ?? NaN,
          )} ms, profile wall ${Date.now() - started} ms, l2Gas ${gasUsed.totalGas.l2Gas}, daGas ${
            gasUsed.totalGas.daGas
          }`,
        )
      }
      await prover.wallet.stop?.()
    },
  )
})
