/**
 * One pre-broadcast sweeps every row of the sandbox's two-row table (DAI, the fee token, and sUSDS): the running
 * relayer sweeps each token sent to the address with no further broadcast. A table repoint derives a new address, and
 * the address published under the earlier table still sweeps through it.
 *
 * Requires `pnpm sandbox:up` from this branch (config service, oxide-relayer). Run:
 *   pnpm --dir packages/front-core test:e2e:sipa-rows
 * The two-row broadcast also rides a ClaimFPC open rail, as the wallet sends it, within the rail's batch caps and for
 * one subscription use. `SIPA_ROWS_PROFILE=1` proves the one-row and two-row batches on a proving PXE and logs gates,
 * proving time and gas.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  BatchCall,
  Contract,
  type ContractFunctionInteraction,
} from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { SipaIntent, deployForwardingTable, SIPAFactoryAbi } from "@oxide/l1-contracts"
import { MockSUsdsAbi } from "@oxide/l1-contracts/abis/MockSUsds.js"
import {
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
  type SipaIntentName,
} from "@obsidion/core/oxide"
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
  readSweepEvents,
  sipaIntentOf,
  type SelfResolvedSipa,
} from "@obsidion/sdk"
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
} from "../../../sdk/test/utils/claimFpcFixture.js"
import { getChainTimestamp } from "../../../sdk/test/utils/index.js"
import { sipaBroadcastPlan, type SipaBroadcastPlan } from "../../src/oxide/sipaBroadcastPlan"

const MANIFEST_URL = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
const L1_RPC_URL = process.env.L1_RPC_URL ?? "http://localhost:8545"
/** Anvil account 0: the sandbox deployer, owner of the factory, the test tokens and the mock sUSDS. */
const DEPLOYER_KEY =
  (process.env.L1_PRIVATE_KEY as `0x${string}` | undefined) ??
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const SWEEP_WAIT_MS = 5 * 60_000
const CHAIN_ID = 31337
const MINT_ABI = parseAbi(["function mint(address to, uint256 amount)"])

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

/** Send `amount` of a row's token to `to`: the test token is minted, sUSDS is a deposit of minted USDS. */
async function fund(token: string, to: Address, amount: bigint): Promise<void> {
  const usds = await l1
    .readContract({ address: token as Address, abi: MockSUsdsAbi, functionName: "USDS" })
    .catch(() => undefined)
  if (!usds) {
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

type TestWallet = TestSetupResult["wallet"]

describe("a SIPA broadcast sweeps every row of its table", () => {
  let setup: TestSetupResult
  let deployment: OxideDeployment
  let table: OxideDeploymentTable
  let resolver: SipaSelfResolver
  let recipient: AztecAddress
  let day: number
  const bound = new Map<
    TestWallet,
    { broadcaster: BroadcasterContract; tokens: Map<string, OxideTokenContract> }
  >()

  const sipaFactory = () => deployment.bridges[0]!.tuple.sipaFactory as Address
  const nonce = () => 1_000 + Math.floor(Math.random() * 100_000)

  const resolve = (forwardingTable: string, user = recipient, at = nonce()) =>
    resolver.resolveAddress({
      protocol: "account",
      user,
      recoveryAccount: deployer.address,
      day,
      nonce: at,
      publicClient: l1,
      sipaFactory: sipaFactory(),
      forwardingTable: forwardingTable as Address,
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

  /** The calls the wallet's broadcast carries for `sipa` under `plan`, checked against every row's subsidy. */
  async function broadcastCalls(
    sipa: SelfResolvedSipa,
    plan: SipaBroadcastPlan,
    wallet: TestWallet = setup.wallet,
    to = recipient,
  ): Promise<ContractFunctionInteraction[]> {
    if ("recoveryAddress" in sipa.sipaArgs) throw new Error("A legacy SIPA in a v6 sandbox")
    await assertSubsidySweepsSipa(l1, {
      routes: plan.routes,
      sipaFactory: sipaFactory(),
      intent: SipaIntent.Deposit,
      deployArgs: sipa.sipaArgs,
      intentData: sipa.intent.intentData,
      sipa: sipa.sipaAddress,
    })
    const notifiers = await Promise.all(
      plan.rows.map((row) => notifier(wallet, row.bridge.l2Token)),
    )
    const { broadcaster } = await contractsOf(wallet)
    return buildSipaSweepBroadcasts(notifiers, broadcaster, {
      recipient: to,
      sharedSecretSalt: sipa.resolution.messageSecret,
      resweepable: sipa.sipaArgs.resweepable,
      intentHash: sipa.intent.intentHash,
      sipa: sipa.sipaAddress,
      deployed: false,
      sipaFactory: sipaFactory(),
      intent: SipaIntent.Deposit,
      deployArgs: sipa.sipaArgs,
      intentData: sipa.intent.intentData,
      proofs: sipa.intent.proofs,
      operationExecutor: deployment.bridges[0]!.tuple.operationExecutor as Address,
      chainId: BigInt(CHAIN_ID),
      routes: plan.routes,
    })
  }

  async function publish(calls: ContractFunctionInteraction[]): Promise<void> {
    await new BatchCall(setup.wallet as never, calls).send({
      from: setup.accounts[0]!.getAddress(),
      fee: { paymentMethod: setup.sponsoredFeePaymentMethod },
    })
  }

  /** One row against two, and the two rows' sweeps with one recipient event. */
  const shapes = (): [string, SipaBroadcastPlan][] => {
    const two = sipaBroadcastPlan(table, CHAIN_ID, "deposit")
    return [
      ["1 notify + 1 op", { routes: two.routes.slice(0, 1), rows: two.rows.slice(0, 1) }],
      ["1 notify + 2 ops", { routes: two.routes, rows: two.rows.slice(0, 1) }],
      ["2 notifies + 2 ops", two],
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

    setup = await setupTest()
    const user = await setup.wallet.createSchnorrAccount(Fr.random(), Fr.random())
    recipient = (await user.getCompleteAddress()).address
    resolver = new SipaSelfResolver({
      stealthScalar: Fr.random().toBigInt(),
      selfSipaKey: Fr.random(),
    })
    day = epochDay(await getChainTimestamp(setup.node))
  }, 900_000)

  afterAll(async () => {
    await setup?.wallet.stop?.()
  })

  it("the relayer sweeps both rows' tokens sent to a freshly published address", async () => {
    const plan = sipaBroadcastPlan(table, CHAIN_ID, "deposit")
    expect(plan.routes.map((route) => route.token.toLowerCase())).toEqual(
      table.rows.map((row) => row.bridge.underlying.toLowerCase()),
    )
    const sipa = await resolve(deployment.forwardingTable!)
    const fromBlock = await l1.getBlockNumber()
    await publish(await broadcastCalls(sipa, plan))

    // Funded only after the broadcast mined: nothing but the pre-broadcast tells the relayer about the address.
    for (const route of plan.routes) await fund(route.token, sipa.sipaAddress, 10n ** 18n)
    const sweeps = await swept(
      sipa.sipaAddress,
      plan.routes.map((route) => route.token),
      fromBlock,
    )
    console.log(
      `[sipa-rows] ${sipa.sipaAddress} swept ${sweeps.length}x: ${sweeps
        .map((sweep) => `${sweep.amount}@${sweep.txHash}`)
        .join(", ")}`,
    )
    expect(sweeps).toHaveLength(plan.routes.length)
  })

  it("a repointed table derives a new address, and the earlier table's address still sweeps", async () => {
    const plan = sipaBroadcastPlan(table, CHAIN_ID, "deposit")
    const at = nonce()
    const before = await resolve(deployment.forwardingTable!, recipient, at)
    await publish(await broadcastCalls(before, plan))

    // The repoint: a new table with the same rows, approved on the factory.
    const owner = await l1.readContract({
      address: sipaFactory(),
      abi: SIPAFactoryAbi,
      functionName: "owner",
    })
    expect(owner.toLowerCase()).toBe(deployer.address.toLowerCase())
    const repointed = await deployForwardingTable(l1Wallet as never, l1 as never, {
      owner: deployer.address,
      rollupVersion: BigInt(deployment.rollupVersion),
      beneficiary: table.beneficiary as Address,
      rows: table.rows.map((row) => ({
        token: row.bridge.underlying as Address,
        portal: row.bridge.portal as Address,
        intents: Object.entries(row.intents).map(([intent, terms]) => ({
          intent: sipaIntentOf(intent as SipaIntentName),
          beneficiaryFee: terms!.beneficiaryFee,
          sweepTip: terms!.sweepTip,
        })),
      })),
    })
    await confirm(
      await l1Wallet.writeContract({
        address: sipaFactory(),
        abi: SIPAFactoryAbi,
        functionName: "blessTable",
        args: [repointed],
      }),
    )
    const after = await resolve(repointed, recipient, at)
    expect(after.sipaAddress.toLowerCase()).not.toBe(before.sipaAddress.toLowerCase())

    // The new address sweeps through the new table's rows, read the way the wallet reads a SIPA's own table.
    const repointedTable = await readDeploymentTable(l1, {
      ...deployment,
      forwardingTable: repointed,
    })
    await publish(
      await broadcastCalls(after, sipaBroadcastPlan(repointedTable, CHAIN_ID, "deposit")),
    )

    const fromBlock = await l1.getBlockNumber()
    const [first] = plan.routes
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
    const innerCalls = async (plan: SipaBroadcastPlan) =>
      (
        await Promise.all(
          (
            await broadcastCalls(
              await resolve(deployment.forwardingTable!, user),
              plan,
              wallet,
              user,
            )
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
    const [, , two] = shapes()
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

    for (const [label, plan] of shapes()) {
      const calls = await innerCalls(plan)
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
      const prover = await setupAdditionalPXE(setup.node, undefined, { proverEnabled: true })
      const from = prover.accounts[0]!.getAddress()
      for (const [label, plan] of shapes()) {
        const sipa = await resolve(deployment.forwardingTable!)
        const payload = await new BatchCall(
          prover.wallet as never,
          await broadcastCalls(sipa, plan, prover.wallet),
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
