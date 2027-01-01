import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createPace } from "@obsidion/core/cadence"
import {
  deploymentOfTuples,
  tableRowByPortal,
  type OxideDeployment,
  type OxideDeploymentTable,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple, SipaGeneration } from "@obsidion/core/types"
import { MintableTokenAbi, MintableTokenBytecode } from "@obsidion/l1-contracts/artifacts.js"
import {
  addForwardingTableRow,
  deployContract,
  deployDepositSIPAFactory,
  deployForwardingTable,
  DEPOSIT_SWEEP_FEE,
} from "@obsidion/l1-contracts/deploy/index.js"
import { readSIPAImplementation } from "@obsidion/l1-contracts/sipa_factory.js"
import {
  EcdsaK256AlphaAuthProvider,
  MAX_SPONSORED_CALLS,
  SipaSelfResolver,
  assertFactoryDeploysSipa,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaEvent,
  chainEpochDay,
  claimBaseFee,
  claimFpcSpendable,
  depositSweepGasLimit,
  readDeploymentTable,
  readRelayReceipts,
  readTokenBalanceAt,
  selfSipaNonce,
  type ClaimSponsorContext,
  type SelfResolvedSipa,
} from "@obsidion/sdk"
import { erc20Abi, keccak256, toBytes, type Address } from "viem"
import { generatePrivateKey } from "viem/accounts"
import { foundry } from "viem/chains"
// The harness's copy, which holds the immutables of the tokens it published.
import { TokenService } from "../../../sdk/src/services/token/TokenService.js"
import { waitForSandboxL1ToL2Message } from "../../../sdk/src/utils/helper.js"
import {
  AZTEC,
  TEST_RAIL_REGISTERED,
  fixtureSponsor,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  txFeeLimit,
} from "../../../sdk/test/utils/claimFpc/claimFpcFixture.js"
import { fundRelayBalance } from "../../../sdk/test/utils/claimFpc/releaseFixture.js"
import { setupAdditionalPXE } from "../../../sdk/test/utils/helper.js"
import {
  publishThrough,
  setupOxideTokenSandbox,
  type OxideTokenSandbox,
} from "../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import {
  relayBalanceOf,
  setupRelay,
  type RelayFixture,
} from "../../../sdk/test/utils/relay/relayFixture.js"
import {
  HARNESS_FEE_BENEFICIARY,
  mintTestTokens,
} from "../../../sdk/test/utils/tee/oxidePortalHarness.js"
import type { BroadcastRelay } from "../../src/engine/deposits/broadcastRelays"
import { createSipaDeposits, type SipaDeposit } from "../../src/engine/deposits/sipaDeposits"
import { readSipaDeployed } from "../../src/engine/deposits/sipaSweep"
import {
  requestSipaSweeps,
  sipaSweepTokens,
  sipaSweepsOwed,
} from "../../src/engine/deposits/sipaSweepTokens"
import { l1PublicClient } from "../../src/engine/page/pageChain"
import { queries } from "../../src/engine/runtime/query"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { memoryStore } from "../../src/engine/store/store"
import { deriveStealthKey, selfSipaResolverKeys } from "../../src/oxide/oxideAccountKeys"
import { claimSipaDeposits } from "../../src/oxide/sipaClaim"
import { sipaRows, type SipaRow } from "../../src/oxide/sipaRows"
import { scanSipaDeposits } from "../../src/oxide/sipaScan"

/**
 * Deposit addresses that hold both tokens of a two-row forwarding table. A sponsored batch on the wallet's ClaimFPC
 * rail requests their sweeps, aztec-relay's relayer runs them on L1, and the deposit sync claims each one on its own
 * row's L2 token.
 *
 * An address of the deployment's factory requests one relay per token. An earlier set's factory may have no
 * `deployAndSweep`: an address of one requests its first token's sweep, which deploys it, and then the second's.
 *
 * Runs on a light node and L1 of its own: `scripts/run_test.sh test/e2e/sipaRowSweeps.e2e.ts`.
 */

/** What the rail lets one account spend: a batch's fee and two sweeps at any L1 fee the rail's terms take. */
const ALLOWANCE = 2_000n * AZTEC
/** The ClaimFPC's relay balance: both depositors' whole allowances. */
const RELAY_BALANCE = 2n * ALLOWANCE

/** The wallet's L1 client. */
const l1 = l1PublicClient({ l1Chain: foundry, l1RpcUrl: process.env.SANDBOX_L1_RPC_URL! })
const query = queries({
  pace: createPace(),
  visible: memoryStore(true).readonly,
  now: () => Date.now(),
})
/** What a sweep request's quote reads of the wallet's page. */
const chain = {
  l1Client: () => l1,
  claimBaseFee: query<[], bigint>("claimBaseFee", { load: () => claimBaseFee(l1) })(),
}

/** A row of the forwarding tables, and what a sender sends of its token to each address. */
interface Bridge {
  token: Address
  portal: Address
  l2Token: string
  symbol: string
  decimals: number
  fee: bigint
  sent: bigint
}

/** A 6-decimal ERC20, its portal, and the L2 token bound to it. */
async function deploySecondBridge(sandbox: OxideTokenSandbox): Promise<Bridge> {
  const { relayerWallet, publicClient, l1Deployment: d } = sandbox.oxideStack
  const [name, symbol, decimals] = ["Second Dollar", "USD2", 6] as const
  const unit = 10n ** BigInt(decimals)
  const token = await deployContract(
    relayerWallet,
    publicClient,
    MintableTokenAbi,
    MintableTokenBytecode,
    [name, symbol, decimals],
  )
  const portalArgs = {
    underlying: EthAddress.fromString(token),
    txAmountCap: 5_000n * unit,
    rate: unit,
    globalLimit: 500_000n * unit,
  }
  const publisher = sandbox.accounts[0]!
  // A publish rebinds its service to the published token, so this is not the sandbox's own.
  const { publishL2Token } = publishThrough(
    await TokenService.create(sandbox.wallet, publisher, sandbox.tokenContract.address),
    publisher,
  )
  const l2Token = await publishL2Token({
    portal: await d.portalFactory.predictPortalAddress(portalArgs),
    teeRegistry: d.teeRegistry.address,
    name,
    symbol,
    decimals,
    maxNoteAmount: portalArgs.txAmountCap,
  })
  const { portal } = await d.portalFactory.deployPortal(portalArgs, l2Token, {
    waitForReceipt: true,
  })
  return {
    token,
    portal: portal.address.toString() as Address,
    l2Token: l2Token.toString(),
    symbol,
    decimals,
    fee: (3n * unit) / 4n,
    sent: 40n * unit,
  }
}

/** Adds `bridge`'s row to a set's forwarding table, for the addresses of its deposit factory. */
async function addRow(
  sandbox: OxideTokenSandbox,
  { forwardingTable, depositSIPAFactory }: SipaGeneration,
  { token, portal, fee }: Bridge,
): Promise<void> {
  const { relayerWallet, publicClient } = sandbox.oxideStack
  await addForwardingTableRow(relayerWallet, publicClient, forwardingTable as Address, {
    token,
    portal,
    factories: [{ sipaFactory: depositSIPAFactory as Address, beneficiaryFee: fee, sweepTip: 0n }],
  })
}

/** A SIPA contract set with a deposit factory of its own, over a table of its own that lists `bridges`. */
async function deployGeneration(
  sandbox: OxideTokenSandbox,
  bridges: readonly Bridge[],
): Promise<SipaGeneration> {
  const { relayerWallet, publicClient, l1Deployment } = sandbox.oxideStack
  const forwardingTable = await deployForwardingTable(relayerWallet, publicClient, {
    owner: relayerWallet.account!.address,
    rollupVersion: sandbox.rollupVersion,
    beneficiary: HARNESS_FEE_BENEFICIARY,
    rows: [],
  })
  const depositSIPAFactory = await deployDepositSIPAFactory(
    relayerWallet,
    publicClient,
    forwardingTable,
  )
  const generation = {
    ...l1Deployment.generation,
    depositSIPAFactory,
    forwardingTable,
    depositSIPAImplementation: await readSIPAImplementation(publicClient, depositSIPAFactory),
  }
  for (const bridge of bridges) await addRow(sandbox, generation, bridge)
  return generation
}

/** A name claim by `user`, which opens its allowance on the rail. */
async function nameClaim(user: AztecAddress) {
  const nameHash = toBytes(keccak256(toBytes(user.toString())))
  return nameClaimGate((await makeNameClaimWitness(user, nameHash, generatePrivateKey())).witness)
}

describe("deposit addresses that hold two row tokens", () => {
  let sandbox: OxideTokenSandbox
  let relay: RelayFixture
  let sponsor: ClaimSponsorContext
  let bridges: [Bridge, Bridge]
  let tuple: OxideEnvTuple
  let deployment: OxideDeployment
  /** The deployment's set, whose addresses its factory's `deployAndSweep` sweeps. */
  let current: SipaGeneration
  /** A set the deployment replaced, whose addresses are swept without `deployAndSweep`. */
  let earlier: SipaGeneration
  let table: OxideDeploymentTable
  let rows: SipaRow[]
  let day: number

  /** A set's forwarding table, as the wallet reads it. */
  const readTable = (set: SipaGeneration) =>
    readDeploymentTable(l1, {
      ...deployment,
      forwardingTable: set.forwardingTable,
      sipaGeneration: set,
    })

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox()
  })
  beforeAll(async () => {
    relay = await setupRelay(
      sandbox.wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
    )
    // A relayer skips the requests mined before its first poll.
    await relay.pollRelayer()
  })
  beforeAll(async () => {
    const { l1Deployment: d, relayerWallet } = sandbox.oxideStack
    const second = await deploySecondBridge(sandbox)
    bridges = [
      {
        token: d.testToken,
        portal: d.tokenPortal,
        l2Token: sandbox.tokenContract.address.toString(),
        symbol: d.immutables.symbol,
        decimals: d.immutables.decimals,
        fee: DEPOSIT_SWEEP_FEE,
        sent: 50n * 10n ** 18n,
      },
      second,
    ]
    current = d.generation
    await addRow(sandbox, current, second)
    earlier = await deployGeneration(sandbox, bridges)

    const shared: Partial<OxideEnvTuple> = {
      ...current,
      priorSipaGenerations: [earlier],
      rollupVersion: sandbox.rollupVersion.toString(),
      sipaRecoveryProtocol: "account",
      // The harness deploys its SIPA factories with its deployer as the account factory.
      accountFactory: relayerWallet.account!.address,
      feeToken: d.testToken,
      relayExecutor: relay.executor,
    }
    const tupleOf = ({ token, portal, l2Token }: Bridge) =>
      ({ ...shared, token, portal, l2Token } as OxideEnvTuple)
    tuple = tupleOf(bridges[0])
    deployment = deploymentOfTuples([tuple, tupleOf(second)])
    table = await readTable(current)
    rows = await sipaRows(table, foundry.id, async (address) => ({
      symbol: await l1.readContract({ address, abi: erc20Abi, functionName: "symbol" }),
      decimals: await l1.readContract({ address, abi: erc20Abi, functionName: "decimals" }),
    }))
    day = await chainEpochDay(sandbox.wallet)
  })
  beforeAll(async () => {
    const fpc = await setupClaimFPC(
      sandbox.wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ allowance: ALLOWANCE })], {
        relayLedger: relay.ledger.address,
      }),
    )
    sponsor = fixtureSponsor(fpc, TEST_RAIL_REGISTERED)
    await fundRelayBalance(sandbox, relay, fpc.fpcAddress, RELAY_BALANCE)
  })
  afterAll(async () => {
    await sandbox?.wallet.stop()
  })

  /** An account's keys. A sync claims every address of its account, so each case has its own. */
  const accountKeys = () => ({
    secret: Fr.random(),
    authProvider: new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer()),
  })

  /** A device with the account's keys in `wallet`, and no deposit records. */
  async function openDevice(
    wallet: OxideTokenSandbox["wallet"],
    keys: ReturnType<typeof accountKeys>,
  ) {
    const account = await wallet.createObsidionAccount(keys.secret, keys.authProvider)
    const user = account.getAddress()
    const spendMetadata = await account.makeDepositSpendMetadataResolver()
    const { masterNullifierHidingKey } = await spendMetadata(user)
    const tokens = new Map<string, TokenService>()
    for (const { l2Token } of bridges) {
      const address = AztecAddress.fromStringUnsafe(l2Token)
      tokens.set(l2Token, await TokenService.create(wallet, account, address))
    }
    const now = Date.now
    const db = openDatabase(memoryBackend())
    const store = createSipaDeposits({ db, account: true, now })
    const pass = { now, wallet, store, tuple, recipient: user, rows }
    return {
      keys,
      user,
      /** The account's balance of each bridge's L2 token. */
      balances: () => Promise.all([...tokens.values()].map((token) => token.getBalance(account))),
      /** The deposit sync's scan, then its claim once L2 has each sweep's message. Returns `sipa`'s record. */
      async sync(sipa: Address): Promise<SipaDeposit> {
        await scanSipaDeposits({
          ...pass,
          node: wallet.node,
          publicClient: l1,
          masterNullifierHidingKey,
          discover: true,
          db,
          stealthPublicKey: deriveStealthKey(keys.secret).publicKey,
          recoveryAccount: sandbox.oxideStack.relayerWallet.account!.address,
          txAmountCap: async ({ portal }) => tableRowByPortal(table, portal)!.txAmountCap,
          l1ChainId: foundry.id,
          networkId: wallet.networkId,
        })
        for (const { messageKey } of (await store.get(sipa))?.pendingSweeps ?? [])
          await waitForSandboxL1ToL2Message(wallet.node, Fr.fromHexString(messageKey))
        await claimSipaDeposits({
          ...pass,
          node: wallet.node as never,
          tokenServiceFor: async (l2Token) => tokens.get(l2Token)!,
        })
        return (await store.get(sipa))!
      },
    }
  }
  type Device = Awaited<ReturnType<typeof openDevice>>

  /** The account's first address of the day under `set`. */
  const resolve = ({ keys, user }: Device, set: SipaGeneration): Promise<SelfResolvedSipa> =>
    new SipaSelfResolver(selfSipaResolverKeys(keys.secret)).resolveAddress({
      user,
      recoveryAccount: sandbox.oxideStack.relayerWallet.account!.address,
      day,
      nonce: selfSipaNonce(0),
      publicClient: l1,
      generation: set,
      rollupVersion: sandbox.rollupVersion,
    })

  /** Sends `sipa` some of each bridge's token. */
  async function fund(sipa: Address): Promise<void> {
    const { relayerWallet, publicClient } = sandbox.oxideStack
    for (const { token, sent } of bridges)
      await mintTestTokens(relayerWallet, publicClient, token, sipa, sent)
  }

  /** `holder`'s L1 balance of each bridge's token. */
  const l1Balances = (holder: Address) =>
    Promise.all(bridges.map(({ token }) => readTokenBalanceAt(l1, token, holder, "latest")))

  /**
   * The wallet's broadcast of an address of `set`: one batch of the rail with its `SIPA` event and a request for each
   * sweep it owes. An account's first one opens its allowance. A later one takes the `relays` requested so far.
   */
  async function broadcast(
    { user }: Device,
    set: SipaGeneration,
    { sipaAddress: sipa, sipaArgs, intent, resolution }: SelfResolvedSipa,
    relays?: BroadcastRelay[],
  ) {
    const page = { chain, now: Date.now }
    const sipaFactory = set.depositSIPAFactory as Address
    const { intentData, intentHash, proofs } = intent
    const deployed = await readSipaDeployed(l1, sipa)
    if (!deployed && !("recoveryAddress" in sipaArgs))
      await assertFactoryDeploysSipa(l1, { sipaFactory, deployArgs: sipaArgs, intentData, sipa })
    const accepted = sipaSweepTokens(await readTable(set), foundry.id, "deposit")
    const requested = await requestSipaSweeps(
      page,
      { wallet: sandbox.wallet, account: { getAddress: () => user } },
      sponsor,
      {
        sipa,
        deployed,
        sipaFactory,
        deployAndSweep: set === current,
        deployArgs: sipaArgs,
        intentData,
        proofs,
        feeJar: HARNESS_FEE_BENEFICIARY,
        gasLimit: (sweep) => depositSweepGasLimit({ chainId: BigInt(foundry.id), ...sweep }),
        // The event takes one of the batch's calls.
        maxRelays: MAX_SPONSORED_CALLS - 1,
      },
      await sipaSweepsOwed(page, tuple, sipa, accepted, relays),
    )
    const event = await buildSipaEvent(sandbox.tokenContract, {
      recipient: user,
      sharedSecretSalt: resolution.messageSecret,
      resweepable: sipaArgs.resweepable,
      intentHash,
    }).request()
    const batch = {
      ...sponsor,
      user,
      innerCalls: [...event.calls, ...requested.calls],
      charge: requested.charge,
    }
    const { receipt } = await sandbox.wallet.sendTx(
      relays
        ? await buildClaimSponsorPayload(batch)
        : await buildClaimSubscribePayload({ ...batch, gate: await nameClaim(user) }),
      { from: NO_FROM, sendMessagesAs: user, additionalScopes: [user] },
    )
    return { relays: requested.relays, charge: requested.charge, txHash: receipt.txHash }
  }

  /** The token each of `relays` sweeps. */
  const tokensOf = (relays: readonly BroadcastRelay[]) => relays.map(({ token }) => token)

  /** Who ran each of `relays`, by the executor's receipts. */
  const ranBy = async (relays: readonly BroadcastRelay[]) => {
    const ids = relays.map(({ requestId }) => requestId)
    return (await readRelayReceipts(l1, relay.executor, ids)).map((receipt) => receipt?.relayer)
  }

  /** Both tokens reached the account, each on its own row's L2 token and less the row's fee. */
  async function expectClaimed(device: Device, { phase, sweeps }: SipaDeposit) {
    expect(phase).toBe("claimed")
    expect(sweeps).toHaveLength(bridges.length)
    expect(sweeps).toEqual(
      expect.arrayContaining(
        bridges.map(({ portal, l2Token, symbol, decimals, fee, sent }) =>
          expect.objectContaining({
            portal,
            l2Token,
            tokenSymbol: symbol,
            tokenDecimals: decimals,
            fee: fee.toString(),
            netAmount: (sent - fee).toString(),
          }),
        ),
      ),
    )
    expect(await device.balances()).toEqual(bridges.map(({ sent, fee }) => sent - fee))
  }

  describe("an address of the deployment's factory", () => {
    let device: Device
    let sipa: Address
    let relays: BroadcastRelay[]
    let record: SipaDeposit

    it("requests one relay per token in one batch, and the allowance pays for both", async () => {
      device = await openDevice(sandbox.wallet, accountKeys())
      const resolved = await resolve(device, current)
      sipa = resolved.sipaAddress
      await fund(sipa)
      const batch = await broadcast(device, current, resolved)
      relays = batch.relays
      expect(tokensOf(relays)).toEqual(bridges.map(({ token }) => token.toLowerCase()))

      const { fpcAddress, fpcArtifact, railId, allowance } = sponsor
      // The batch's fee limit, and the max cost of each relay, which the ledger holds.
      expect(
        await claimFpcSpendable(sandbox.wallet, fpcAddress, fpcArtifact, device.user, railId),
      ).toBe(allowance - (await txFeeLimit(sandbox.node, batch.txHash)) - batch.charge)
      expect(await relayBalanceOf(relay, fpcAddress)).toBe(RELAY_BALANCE - batch.charge)
    })

    it("is swept of both tokens by the relayer, each for its row's fee", async () => {
      const feesBefore = await l1Balances(HARNESS_FEE_BENEFICIARY)
      await relay.pollRelayer()
      expect(await ranBy(relays)).toEqual([relay.relayerAddress, relay.relayerAddress])
      expect(await l1Balances(sipa)).toEqual([0n, 0n])
      expect(await l1Balances(HARNESS_FEE_BENEFICIARY)).toEqual(
        bridges.map(({ fee }, i) => feesBefore[i]! + fee),
      )
    })

    it("has each sweep claimed on its own row's L2 token", async () => {
      record = await device.sync(sipa)
      await expectClaimed(device, record)
    })

    it("is rebuilt with both sweeps by a fresh device", async () => {
      const { wallet } = await setupAdditionalPXE(sandbox)
      try {
        const fresh = await openDevice(wallet, device.keys)
        expect((await fresh.sync(sipa)).sweeps).toEqual(record.sweeps)
        expect(await fresh.balances()).toEqual(await device.balances())
      } finally {
        await wallet.stop()
      }
    })
  })

  describe("an address of an earlier set, swept without deployAndSweep", () => {
    it("is deployed by its first token's sweep, and swept of the second once it has code", async () => {
      const device = await openDevice(sandbox.wallet, accountKeys())
      const resolved = await resolve(device, earlier)
      const sipa = resolved.sipaAddress
      expect(sipa).not.toBe((await resolve(device, current)).sipaAddress)
      await fund(sipa)

      const first = await broadcast(device, earlier, resolved)
      expect(tokensOf(first.relays)).toEqual([bridges[0].token.toLowerCase()])
      await relay.pollRelayer()
      expect(await ranBy(first.relays)).toEqual([relay.relayerAddress])
      expect(await readSipaDeployed(l1, sipa)).toBe(true)
      expect(await l1Balances(sipa)).toEqual([0n, bridges[1].sent])

      const second = await broadcast(device, earlier, resolved, first.relays)
      expect(tokensOf(second.relays)).toEqual([bridges[1].token.toLowerCase()])
      await relay.pollRelayer()
      expect(await ranBy(second.relays)).toEqual([relay.relayerAddress])
      expect(await l1Balances(sipa)).toEqual([0n, 0n])

      await expectClaimed(device, await device.sync(sipa))
    })
  })
})
