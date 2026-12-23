/**
 * ClaimFPC e2e on the oxide token: a deposit address's publish and sweep, and a sign-up's publish
 * beside its recovery entries. No batch here carries an account call or a user signature.
 *
 *  1. The user self-resolves a deposit address (`SipaSelfResolver`), and a sender funds it on L1.
 *  2. The address's first publish rides `subscribe` on the registration-gated rail: one tx opens
 *     the allowance, sends the token's `SIPA` event and requests the factory's `deployAndSweep`
 *     from aztec-relay.
 *  3. A relayer in this process runs the sweep, and the deposit becomes claimable on L2.
 *  4. A later publish rides `sponsor`. Nothing keeps a nullifier, so an address can be published
 *     again.
 *  5. A sign-up's first batch rides `subscribe` on the NameClaim-gated rail, and posts its recovery
 *     entries beside the event.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, type BaseAccount } from "@aztec-labs/aztec.js/account"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import type { ExecutionPayload, TxHash } from "@aztec-labs/stdlib/tx"
import { erc20Abi, hexToNumber, keccak256, parseUnits, toBytes, type Address, type Hex } from "viem"
import { generatePrivateKey } from "viem/accounts"
import { readForwardingTableRow } from "@obsidion/l1-contracts/forwarding_table.js"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import { DEPLOY_AND_SWEEP_SELECTOR } from "@obsidion/l1-contracts/sipa_factory.js"
import {
  SipaSelfResolver,
  buildSipaEvent,
  buildSponsoredRelays,
  depositSweepGasLimit,
  epochDay,
  fetchSipaEvents,
  planSipaSweeps,
  readDepositFee,
  readRelayReceipt,
  type RequestedRelay,
  type SelfResolvedSipa,
} from "../../src/index.js"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  byAnyEntry,
  relayEntry,
  relayForwarderEntries,
  type ClaimFpcRailPolicy,
} from "../../src/feePaymentMethod/index.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { claimFpcSpendable, claimSponsorOf } from "../../src/services/claimFpc/claimSponsor.js"
import { noticeboardPostInteractions } from "../../src/services/noticeboard/noticeboard.js"
import { L1_CHAIN_ID } from "../../src/utils/constants.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { TIMEOUT, getChainTimestamp } from "../utils/index.js"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import { HARNESS_FEE_BENEFICIARY, mintTestTokens } from "../utils/tee/oxidePortalHarness.js"
import {
  AZTEC,
  TEST_NAME_PORTAL_RECIPIENT,
  TEST_RAIL_REGISTERED,
  TEST_RAIL_REGISTRATION,
  type ClaimFPCFixture,
  fixtureRail,
  getClaimFPCArtifact,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  makeTestRegistrant,
  nameClaimGate,
  openRailSpec,
  registrationGate,
  sendRegistrationMessage,
  setupClaimFPC,
  testL1Client,
  testNamePortalAccount,
  txFeeLimit,
  type TestRegistrant,
} from "../utils/claimFpc/claimFpcFixture.js"
import { readSweepEvents, readDepositMessageKey } from "../utils/oxide/sipaSweeps.js"
import { fundRelayBalance } from "../utils/claimFpc/releaseFixture.js"
import { signUpRecoveryEntries } from "../utils/claimFpc/signUpRecoveryEntries.js"
import { type RelayFixture, relayBalanceOf, setupRelay } from "../utils/relay/relayFixture.js"

const NONCE = 4242
const DEPOSIT_AMOUNT = 50n * 10n ** 18n
/** What the FPC's relay balance starts with: a few sweeps' worth. */
const RELAY_BALANCE = 2_000n * AZTEC
/**
 * Setup needs its own budget, well above the shared per-test `TIMEOUT`: the sandbox accounts, the
 * relay's contracts and the registration message all land in one hook.
 */
const SETUP_TIMEOUT = 900_000

describe("ClaimFPC: a deposit address's sponsored publish and sweep (e2e)", () => {
  let sandbox: OxideTokenSandbox
  let admin: BaseAccount
  let user: ObsidionAccount
  let relay: RelayFixture
  let fpc: ClaimFPCFixture
  /** The registration-gated rail a registered user's deposit addresses publish on. */
  let depositRail: ClaimFpcRailPolicy
  /** The NameClaim-gated rail a sign-up's batches ride. */
  let signUpRail: ClaimFpcRailPolicy
  let resolver: SipaSelfResolver
  let day: number
  /** The user's deposit address: what its publishes announce and the relay sweeps. */
  let resolved: SelfResolvedSipa
  /** The sweep the first publish requested. */
  let sweepRequest: RequestedRelay
  let messageLeafIndex: bigint
  let registrant: TestRegistrant

  async function freshUser(): Promise<ObsidionAccount> {
    const provider = new EcdsaK256AlphaAuthProvider(
      new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
    )
    return sandbox.wallet.createObsidionAccount(Fr.random(), provider)
  }

  /** Self-resolves `(day, nonce)` into `owner`'s deposit intent and its factory's prediction. */
  function resolveSipa(owner: ObsidionAccount, nonce: number): Promise<SelfResolvedSipa> {
    return resolver.resolveAddress({
      user: owner.getAddress(),
      recoveryAccount: sandbox.oxideStack.relayerWallet.account!.address,
      day,
      nonce,
      publicClient: sandbox.oxideStack.publicClient,
      generation: sandbox.oxideStack.l1Deployment.generation,
      rollupVersion: sandbox.rollupVersion,
    })
  }

  /** The token call that sends `sipa`'s `SIPA` event to `owner`. */
  async function publishCall(owner: ObsidionAccount, sipa: SelfResolvedSipa) {
    const event = buildSipaEvent(sandbox.tokenContract, {
      recipient: owner.getAddress(),
      sharedSecretSalt: sipa.resolution.messageSecret,
      resweepable: sipa.sipaArgs.resweepable,
      intentHash: sipa.intent.intentHash,
    })
    return (await event.request()).calls[0]!
  }

  /** The FPC calls that request the sweep of the test token from the user's undeployed address. */
  function sweepRelays() {
    const { l1Deployment } = sandbox.oxideStack
    const sponsor = claimSponsorOf(depositRail, fpc.fpcAddress, fpc.fpcArtifact)
    const plan = planSipaSweeps(sponsor.policy, {
      sipa: resolved.sipaAddress,
      deployed: false,
      sipaFactory: l1Deployment.depositSIPAFactory,
      deployArgs: resolved.sipaArgs,
      intentData: resolved.intent.intentData,
      proofs: resolved.intent.proofs,
      feeJar: HARNESS_FEE_BENEFICIARY,
      tokens: [l1Deployment.testToken],
      gasLimit: (sweep) => depositSweepGasLimit({ chainId: BigInt(L1_CHAIN_ID.LOCAL), ...sweep }),
      maxRelays: 1,
    })
    return buildSponsoredRelays(sandbox.wallet, relay.l1, sponsor, plan.relays)
  }

  const railBatch = (rail: ClaimFpcRailPolicy, owner: ObsidionAccount, calls: FunctionCall[]) => ({
    fpcAddress: fpc.fpcAddress,
    fpcArtifact: fpc.fpcArtifact,
    railId: rail.railId,
    policy: rail.policy,
    user: owner.getAddress(),
    innerCalls: calls,
  })

  /** Sends `payload` with `owner` as the reader of its notes and the recipient of its events. */
  async function send(owner: ObsidionAccount, payload: ExecutionPayload): Promise<TxHash> {
    const sent = await sandbox.wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: owner.getAddress(),
      additionalScopes: [owner.getAddress()],
    })
    return (sent as { receipt: { txHash: TxHash } }).receipt.txHash
  }

  const spendable = (rail: ClaimFpcRailPolicy, owner: ObsidionAccount) =>
    claimFpcSpendable(
      sandbox.wallet,
      fpc.fpcAddress,
      fpc.fpcArtifact,
      owner.getAddress(),
      rail.railId,
    )

  /** The salts of the `SIPA` events `owner` can read. */
  const publishedSalts = async (owner: ObsidionAccount) =>
    (await fetchSipaEvents(sandbox.wallet, sandbox.tokenContract.address, owner.getAddress())).map(
      (event) => event.sharedSecretSalt.toString(),
    )

  const l1TokenBalance = (holder: Address) =>
    sandbox.oxideStack.publicClient.readContract({
      address: sandbox.oxideStack.l1Deployment.testToken,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [holder],
    })

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox()
    admin = sandbox.accounts[0]!
    const { wallet, node, sponsoredFeePaymentMethod } = sandbox
    user = await freshUser()
    relay = await setupRelay(wallet, admin, sponsoredFeePaymentMethod)

    resolver = new SipaSelfResolver({
      stealthScalar: Fr.random().toBigInt(),
      selfSipaKey: Fr.random(),
    })
    day = epochDay(await getChainTimestamp(node))
    resolved = await resolveSipa(user, NONCE)

    // The rails of a deployment that sweeps deposit addresses: any call on both, and on the
    // registered user's the FPC's relay forwarders with the one L1 function they may request.
    fpc = await setupClaimFPC(
      wallet,
      admin,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig(
        [
          {
            name: TEST_RAIL_REGISTERED,
            gate: "registration",
            entries: [
              byAnyEntry(),
              ...(await relayForwarderEntries(await getClaimFPCArtifact())),
              relayEntry(
                sandbox.oxideStack.l1Deployment.depositSIPAFactory,
                hexToNumber(DEPLOY_AND_SWEEP_SELECTOR),
                RELAY_GAS_LIMITS.DEPOSIT_SWEEP_CAP,
              ),
            ],
          },
          openRailSpec({ name: TEST_RAIL_REGISTRATION }),
        ],
        { relayLedger: relay.ledger.address },
      ),
    )
    depositRail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    signUpRail = fixtureRail(fpc, TEST_RAIL_REGISTRATION)

    await fundRelayBalance(sandbox, relay, fpc.fpcAddress, RELAY_BALANCE)
    // The relayer skips the requests mined before its first poll.
    await relay.pollRelayer()

    // The portal's attestation for this user's L1 account, standing in for oxide's NamePortal: the
    // anvil EOA the fixture config pins as the sender puts it in the Inbox.
    const nodeInfo = await node.getNodeInfo()
    registrant = makeTestRegistrant()
    const message = await sendRegistrationMessage(
      testL1Client(testNamePortalAccount()),
      nodeInfo.l1ContractAddresses.inboxAddress.toString() as Hex,
      TEST_NAME_PORTAL_RECIPIENT,
      registrant,
      { rollupVersion: nodeInfo.rollupVersion },
    )
    await waitForSandboxL1ToL2Message(wallet.node, message.messageHash, { timeoutSeconds: 120 })
    messageLeafIndex = message.leafIndex
  }, SETUP_TIMEOUT)

  it(
    "subscribes, publishes a funded self-resolved SIPA and requests its sweep in ONE tx",
    async () => {
      const { publicClient, relayerWallet, l1Deployment } = sandbox.oxideStack
      // A sender funds the counterfactual address with the portal's underlying token.
      await mintTestTokens(
        relayerWallet,
        publicClient,
        l1Deployment.testToken,
        resolved.sipaAddress,
        DEPOSIT_AMOUNT,
      )

      // What the wallet's first broadcast of a funded address sends. The gate is the portal's
      // message, so the user signs nothing.
      const sweeps = await sweepRelays()
      expect(sweeps.requests).toHaveLength(1)
      sweepRequest = sweeps.requests[0]!
      const txHash = await send(
        user,
        await buildClaimSubscribePayload({
          ...railBatch(depositRail, user, [await publishCall(user, resolved), ...sweeps.calls]),
          charge: sweeps.charge,
          gate: registrationGate(registrant, { leafIndex: messageLeafIndex }),
        }),
      )

      expect(await publishedSalts(user)).toContain(resolved.resolution.messageSecret.toString())
      // The allowance the subscribe opened pays this one tx: its fee limit and the sweep's max
      // cost, which the ledger holds out of the FPC's relay balance.
      expect(sweeps.charge).toBe(sweepRequest.maxCost)
      expect(await spendable(depositRail, user)).toBe(
        depositRail.allowance - (await txFeeLimit(sandbox.node, txHash)) - sweeps.charge,
      )
      expect(await relayBalanceOf(relay, fpc.fpcAddress)).toBe(RELAY_BALANCE - sweeps.charge)
    },
    TIMEOUT,
  )

  it(
    "a relayer sweeps the published address, and the deposit becomes claimable",
    async () => {
      const { publicClient, l1Deployment } = sandbox.oxideStack
      const sipa = resolved.sipaAddress
      const route = {
        forwardingTable: l1Deployment.forwardingTable,
        token: l1Deployment.testToken,
        rowKey: l1Deployment.depositSIPAFactory,
      }
      const feeJarBefore = await l1TokenBalance(HARNESS_FEE_BENEFICIARY)
      expect(await publicClient.getCode({ address: sipa })).toBeUndefined()

      await relay.pollRelayer()

      // The factory deployed the clone at the address the sender funded, and swept it.
      const receipt = await readRelayReceipt(relay.l1, relay.executor, sweepRequest.requestId)
      expect(receipt?.relayer).toBe(relay.relayerAddress)
      expect(await publicClient.getCode({ address: sipa })).toBeTruthy()

      // Read with no explicit bounds, as every caller does: a scan bounded by a cached head ends
      // one block before the sweep just mined.
      const sweeps = await readSweepEvents(publicClient, sipa)
      expect(sweeps).toHaveLength(1)
      // The sweep forwards the amount less the row's deposit fee, and pays the row's sweep tip to
      // the fee jar the request named.
      const fee = await readDepositFee(publicClient, route)
      expect(sweeps[0]!.amount).toBe(DEPOSIT_AMOUNT - fee)
      const row = await readForwardingTableRow(
        publicClient,
        route.forwardingTable,
        route.token,
        route.rowKey,
      )
      expect((await l1TokenBalance(HARNESS_FEE_BENEFICIARY)) - feeJarBefore).toBe(row!.sweepTip)

      const messageKey = await readDepositMessageKey(
        publicClient,
        l1Deployment.tokenPortal,
        sweeps[0]!.txHash,
        sweeps[0]!.index,
      )
      expect(messageKey).not.toBeNull()
      await waitForSandboxL1ToL2Message(sandbox.node, messageKey!, { timeoutSeconds: 300 })

      const balanceBefore = await sandbox.tokenService.getBalance(user)
      await sandbox.wallet.atAnchor(
        () =>
          sandbox.tokenContract
            .withWallet(sandbox.wallet)
            .methods.store_deposit(
              new Fr(sweeps[0]!.index),
              sweeps[0]!.amount,
              user.getAddress(),
              resolved.resolution.messageSecret,
            )
            .simulate({ from: user.getAddress() }),
        { fresh: true },
      )
      const balanceAfter = await sandbox.tokenService.getBalance(user)
      expect(balanceAfter - balanceBefore).toBe(sweeps[0]!.amount)

      // Spend it: the user has no notes, so this transfer claims the deposit on chain as it goes,
      // with no claim tx of its own.
      const transferHuman = "10"
      const transferAmount = parseUnits(transferHuman, sandbox.tokenDecimals)
      const adminBalanceBefore = await sandbox.tokenService.getBalance(admin)
      const transfer = await sandbox.tokenService.sendToken(admin.getAddress(), transferHuman, {
        userAccount: user,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
      })
      await transfer.txPromise

      expect(await sandbox.tokenService.getBalance(user)).toBe(balanceAfter - transferAmount)
      expect(await sandbox.tokenService.getBalance(admin)).toBe(adminBalanceBefore + transferAmount)
    },
    TIMEOUT,
  )

  it(
    "allows re-publishing the same resolution; discovery dedups the identical events",
    async () => {
      // Nothing keeps a nullifier, so a publish of an already-published address succeeds. That
      // un-wedges a client whose publish landed and whose record of it did not. It costs the
      // sender's allowance, and the scan dedups the events by shared secret.
      const before = await spendable(depositRail, user)
      const txHash = await send(
        user,
        await buildClaimSponsorPayload(
          railBatch(depositRail, user, [await publishCall(user, resolved)]),
        ),
      )

      const salt = resolved.resolution.messageSecret.toString()
      expect((await publishedSalts(user)).filter((published) => published === salt)).toHaveLength(2)
      expect(await spendable(depositRail, user)).toBe(
        before - (await txFeeLimit(sandbox.node, txHash)),
      )
    },
    TIMEOUT,
  )

  it(
    "subscribes a sign-up whose first batch publishes its address beside its recovery entries",
    async () => {
      const signUp = await freshUser()
      const sipa = await resolveSipa(signUp, NONCE + 1)
      const entries = await signUpRecoveryEntries()
      const posts = await noticeboardPostInteractions(
        sandbox.wallet,
        sandbox.contractService,
        entries,
      )
      const calls = [
        await publishCall(signUp, sipa),
        ...(await Promise.all(posts.map(async (post) => (await post.request()).calls[0]!))),
      ]

      const { witness } = await makeNameClaimWitness(
        signUp.getAddress(),
        toBytes(keccak256(toBytes("sign-up-publish"))),
        generatePrivateKey(),
      )
      const txHash = await send(
        signUp,
        await buildClaimSubscribePayload({
          ...railBatch(signUpRail, signUp, calls),
          gate: nameClaimGate(witness),
        }),
      )

      expect(await publishedSalts(signUp)).toEqual([sipa.resolution.messageSecret.toString()])
      // One log per entry, the event's, and the allowance note's delivery log.
      const effect = await sandbox.node.getTxEffect(txHash)
      expect(effect!.data.privateLogs).toHaveLength(entries.length + 2)
      expect(await spendable(signUpRail, signUp)).toBe(
        signUpRail.allowance - (await txFeeLimit(sandbox.node, txHash)),
      )
    },
    TIMEOUT * 2,
  )
})
