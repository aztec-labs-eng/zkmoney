/**
 * ClaimFPC e2e: rail-scoped, top-of-stack sponsorship against a live sandbox.
 *
 *  1. `subscribe` — one tx takes a fresh, never-funded account from nothing to initialized + first
 *     transfer: the batch carries the account class's no-payload setup constructor plus the
 *     transfer (both matched by the rail's `ByAny` entry), admitted by the rail's NameClaim gate
 *     (the synthetic domain-owner claim plus the bootstrap-key L2 binding signature).
 *  2. `sponsor` — follow-up batches; the rail's SubscriptionNote decrements and refills after the
 *     configured window once exhausted.
 *  3. RAIL INDEPENDENCE: the same deployment's second rail has its own note, its own allowance and
 *     its own one-subscription nullifier, and a rail configured never to refill stays spent.
 *  4. A PER-CALL policy FPC beside the open one: its committed calls dispatch with the inventory
 *     declared as limits, and anything uncommitted is refused.
 *  5. Negative paths: a forged policy witness, a call targeting the FPC itself, a declared fee
 *     above the `ByAny` entry's per-batch budget, a bad claim signature, a gate receipt naming
 *     another user, a rail whose gate selector is not a gate.
 *
 * The main fixture's first rail is production-shaped: one `ByAny` entry, so every batch under it —
 * account setup, transfers, paylink deposits and claims — dispatches without per-flavor entries.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { NO_FROM, BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import { FunctionCall, type ContractArtifact } from "@aztec/stdlib/abi"
import { ExecutionPayload, type TxHash } from "@aztec/stdlib/tx"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import { keccak256, toBytes, type Hex } from "viem"
import {
  TestTokenContract,
  ClaimFPCContract,
  ContractService,
  DEFAULT_CONTRACTS,
  Network,
  NodeContractServiceStorage,
  claimFpcOverheadGas,
  getHardcodedArtifact,
} from "@obsidion/contracts"
import type { PXE } from "@aztec/pxe/server"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { OidcKeyRegistryServer } from "../../../backend/oidc-jwk-cron/src/services/OidcKeyRegistryServer"
import { GOOGLE_CLIENT_ID, restoreFetch } from "../utils/index.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
} from "../utils/zkJwtFixtureHelpers.js"
import { generateZkJwtFixtureForCaller } from "../utils/generateZkJwtFixture.js"
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH,
  type ClaimFpcMeasuredTx,
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcCallGas,
  claimFpcSponsoredFee,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT, deployTestToken, getChainTimestamp, mintTokensToPrivate } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import {
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
} from "../../src/services/paylink/paylinkKeys.js"
import {
  buildDistributeSignatures,
  derivePotSigningPubkey,
  padSplitSignerPubkeys,
  signPotProposal,
} from "../../src/services/paylink/potSigning.js"
import {
  TEST_CLAIM_FPC_PASSWORD,
  TEST_MAX_FEE_PER_GAS,
  TEST_RAIL_REGISTERED,
  type ClaimFPCFixture,
  byAnyEntry,
  classWitnessFor,
  fixtureRail,
  getClaimFPCArtifact,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  makeTestRegistrant,
  noGate,
  openRailSpec,
  registrationGate,
  sendRegistrationMessage,
  setupClaimFPC,
  testL1Client,
  testNamePortalAccount,
  TEST_RAIL_VOUCHER,
  type TestRegistrant,
  voucherRailSpec,
} from "../utils/claimFpcFixture.js"
import { withClaimFpcGasCapture, withClaimFpcGasRecord } from "../utils/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../utils/claimFpcShapes.js"
import { emptyTransferMeta } from "@obsidion/core/constants"

const TRANSFER_AMOUNT = 10n ** 18n
const BOOTSTRAP_PK = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("grego")))
/** The fixture's second rail: same gate, one use, never refilling. */
const SINGLE_SHOT_RAIL = "single-shot"
/** The fixture's registration-gated rails; two of them, so one message cannot open both. */
const MESSAGE_RAIL = "message-gated"
const MESSAGE_RAIL_ALT = "message-gated-alt"

describe("ClaimFPC: rail-scoped sponsorship (e2e)", () => {
  let wallet: ObsidionWalletTest
  let admin: BaseAccount
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let recipient: AztecAddress
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let token: TestTokenContract
  let fpc: ClaimFPCFixture
  let fpcContract: ClaimFPCContract
  let paylinkArtifact: ContractArtifact
  let emailArtifact: ContractArtifact
  let splitArtifact: ContractArtifact
  let accountArtifact: ContractArtifact
  let accountContract: Contract
  let accountWitness: ClassWitnessInput
  let sponsoredRail: ClaimFpcRailPolicy
  let singleShotRail: ClaimFpcRailPolicy
  let messageRail: ClaimFpcRailPolicy
  let messageRailAlt: ClaimFpcRailPolicy
  let contractService: ContractService
  let inboxAddress: Hex
  let rollupVersion: number
  let portalL1: ReturnType<typeof testL1Client>

  /** The allowance the deployed config gives a rail — the note's starting `uses` plus one. */
  function railMaxTx(fixture: ClaimFPCFixture, rail: ClaimFpcRailPolicy): number {
    return fixture.config.rails[rail.railId]!.max_tx
  }

  function transferInteraction(from: AztecAddress, nonce: number, amount = TRANSFER_AMOUNT) {
    return token.methods.transfer(from, recipient, amount, emptyTransferMeta(), nonce)
  }

  async function buildSponsoredTransfer(
    account: ObsidionAccount,
    provider: EcdsaK256AlphaAuthProvider,
    nonce: number,
    amount = TRANSFER_AMOUNT,
    fpcAddress?: AztecAddress,
    extraIntents: Fr[] = [],
  ) {
    const interaction = transferInteraction(account.getAddress(), nonce, amount)
    const call = (await interaction.request()).calls[0]!
    const intentHash = await computeAuthWitMessageHash(
      { caller: fpcAddress ?? fpc.fpcAddress, action: interaction },
      { chainId: account.getChainId(), version: account.getVersion() },
    )
    const intentHashes = [intentHash, ...extraIntents]
    const combinedWitness = await provider.createAuthWit(
      await computeIntentsOnlySignatureHash(intentHashes),
    )
    return { call, intentHash, intentHashes, combinedWitness }
  }

  async function buildAuthorizeIntentsCall(intentHash: Fr) {
    return (
      await accountContract.methods.authorize_intents(padIntentHashes([intentHash])).request()
    ).calls[0]!
  }

  beforeAll(async () => {
    const setup = await setupTest()
    wallet = setup.wallet
    admin = setup.accounts[0]!
    sponsoredFeePaymentMethod = setup.sponsoredFeePaymentMethod
    contractService = setup.contractService
    recipient = setup.accounts[1]!.getAddress()

    // Fresh user: registered + funded with tokens, NEVER initialized (no self-tx).
    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    userAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    user = await wallet.createObsidionAccount(Fr.random(), userAuthProvider)

    const deployed = await deployTestToken(
      wallet,
      admin.getAddress(),
      admin.getAddress(),
      user.getAddress(),
      TRANSFER_AMOUNT * 100n,
    )
    token = deployed.contract as TestTokenContract

    accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    accountContract = Contract.at(user.getAddress(), accountArtifact, wallet)
    accountWitness = await classWitnessFor(await user.getContractInstance())

    paylinkArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect)
    emailArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkEmail)
    splitArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkSplit)

    // Four rails on one deployment. The first is production-shaped: ONE `ByAny` entry, allowance
    // 20 — subscribe burns 1, then the sponsor test, the bare authorize_intents, the overhead
    // batch, the public-call batch, the sponsored paylink creations + claims, and the split
    // lifecycle's seven sponsored txs each burn one more. The second exists to be independent of
    // it: same gate, one use, no refill. The last two are gated on the portal's L1->L2 message
    // instead, and there are two of them so a spent message can be shown not to open the other.
    fpc = await setupClaimFPC(
      wallet,
      admin,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([
        openRailSpec({ maxTx: 20 }),
        openRailSpec({ name: SINGLE_SHOT_RAIL, maxTx: 1, refillPeriodSeconds: 0n }),
        openRailSpec({ name: MESSAGE_RAIL, gate: "registration", maxTx: 10 }),
        openRailSpec({ name: MESSAGE_RAIL_ALT, gate: "registration", maxTx: 10 }),
      ]),
    )
    sponsoredRail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    singleShotRail = fixtureRail(fpc, SINGLE_SHOT_RAIL)
    messageRail = fixtureRail(fpc, MESSAGE_RAIL)
    messageRailAlt = fixtureRail(fpc, MESSAGE_RAIL_ALT)
    fpcContract = ClaimFPCContract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet)

    const nodeInfo = await wallet.node.getNodeInfo()
    inboxAddress = nodeInfo.l1ContractAddresses.inboxAddress.toString() as Hex
    rollupVersion = nodeInfo.rollupVersion
    portalL1 = testL1Client(testNamePortalAccount())
  }, TIMEOUT)

  /**
   * Put a name-ownership message for `registrant` in the Inbox and wait until it is consumable.
   * Sent by the anvil EOA the fixture config pins as the portal unless another index is named.
   */
  async function deliverRegistrationMessage(
    registrant: TestRegistrant,
    senderIndex?: number,
  ): Promise<{ leafIndex: bigint }> {
    const l1 =
      senderIndex === undefined ? portalL1 : testL1Client(testNamePortalAccount(senderIndex))
    const message = await sendRegistrationMessage(l1, inboxAddress, fpc.fpcAddress, registrant, {
      rollupVersion,
    })
    await waitForSandboxL1ToL2Message(wallet, admin, message.messageHash, { timeoutSeconds: 120 })
    return message
  }

  /** Point the ContractService singleton at `pxe`; account registration follows the singleton. */
  function repointContractService(pxe: PXE) {
    ContractService.resetInstance()
    ContractService.getInstance(
      new NodeContractServiceStorage(Network.SANDBOX),
      wallet.node,
      pxe,
      Network.SANDBOX,
      { source: "local-ledger", oxideEnvProfile: null },
    )
  }

  /** A never-initialized account funded with tokens — what a first sponsored tx starts from. */
  async function freshFundedUser(): Promise<{
    account: ObsidionAccount
    provider: EcdsaK256AlphaAuthProvider
    secret: Fr
  }> {
    const provider = new EcdsaK256AlphaAuthProvider(
      new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
    )
    const secret = Fr.random()
    const account = await wallet.createObsidionAccount(secret, provider)
    await mintTokensToPrivate(token, wallet, account.getAddress(), TRANSFER_AMOUNT * 100n, {
      from: admin.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })
    return { account, provider, secret }
  }

  it(
    "claim + account setup + first transfer in one sponsored tx",
    async () => {
      expect(await user.getIsInitialized()).toBe(false)
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        1,
      )
      // Onboarding is just another batched call: the account class's no-payload setup
      // entrypoint, built client-side and dispatched like the rest of the batch.
      const [pubKeyX, pubKeyY] = await userAuthProvider.getPubkeys()
      const setupCall = (
        await accountContract.methods
          .entrypoint_setup_intents_only(
            padIntentHashes([intentHash]),
            Array.from(pubKeyX),
            Array.from(pubKeyY),
          )
          .request()
      ).calls[0]!

      const payload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user.getAddress(),
        innerCalls: [setupCall, call],
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        gate: nameClaimGate(witness),
      })

      // Not recorded: the shipped NameClaim rail admits `broadcast_sipa` alone, so a NameClaim
      // subscribe carrying setup and a transfer is a fixture convenience, not a shape the table
      // should price. The registration-gated cases below record the real first-tx shapes.
      await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        fee: claimFpcSponsoredFee(sponsoredRail.policy, []),
      })

      expect(await user.getIsInitialized()).toBe(true)
      const uses = await fpcContract.methods
        .get_subscription_uses(user.getAddress(), sponsoredRail.railId)
        .simulate({ from: user.getAddress() })
      expect(Number(uses.result)).toBe(railMaxTx(fpc, sponsoredRail) - 1)
    },
    TIMEOUT,
  )

  it(
    "sponsor: a follow-up transfer decrements the rail's subscription",
    async () => {
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        2,
      )
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
      })

      const flavor = "sponsor[authorize_intents,test_token.transfer]"
      await wallet.sendTx(
        payload,
        withClaimFpcGasRecord(flavor, payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress()],
          fee: sponsoredFeeFor(sponsoredRail.policy, flavor),
        }),
      )

      const uses = await fpcContract.methods
        .get_subscription_uses(user.getAddress(), sponsoredRail.railId)
        .simulate({ from: user.getAddress() })
      expect(Number(uses.result)).toBe(railMaxTx(fpc, sponsoredRail) - 2)
    },
    TIMEOUT,
  )

  it(
    "sponsor: an exhausted allowance refuses, then refills after the refill period",
    async () => {
      // Tiny second FPC: allowance 2 (subscribe consumes 1), short refill window.
      // The SAME user re-subscribes here -- the subscription nullifier is siloed
      // per FPC instance -- with the same open policy so the transfer stays sponsorable.
      const REFILL_SECONDS = 300
      const fpc2 = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([
          openRailSpec({ maxTx: 2, refillPeriodSeconds: BigInt(REFILL_SECONDS) }),
        ]),
      )
      const fpc2Rail = fixtureRail(fpc2, TEST_RAIL_REGISTERED)
      const fpc2Contract = ClaimFPCContract.at(fpc2.fpcAddress, fpc2.fpcArtifact, wallet)
      const sendOpts = {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        // Every send below — the subscribe included — carries [authorize_intents, transfer].
        fee: claimFpcSponsoredFee(fpc2Rail.policy, [
          { name: "authorize_intents" },
          { name: "transfer" },
        ]),
      }

      const sponsorOnce = async (nonce: number) => {
        const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
          user,
          userAuthProvider,
          nonce,
          TRANSFER_AMOUNT,
          fpc2.fpcAddress,
        )
        return buildClaimSponsorPayload({
          fpcAddress: fpc2.fpcAddress,
          fpcArtifact: fpc2.fpcArtifact,
          railId: fpc2Rail.railId,
          policy: fpc2Rail.policy,
          user: user.getAddress(),
          innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
          classWitnesses: [accountWitness, undefined],
          intentHashes: [intentHash],
          combinedAuthWitness: combinedWitness,
        })
      }

      // Subscribe (first use: allowance 2 -> 1).
      {
        const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
        const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
          user,
          userAuthProvider,
          30,
          TRANSFER_AMOUNT,
          fpc2.fpcAddress,
        )
        const payload = await buildClaimSubscribePayload({
          fpcAddress: fpc2.fpcAddress,
          fpcArtifact: fpc2.fpcArtifact,
          railId: fpc2Rail.railId,
          policy: fpc2Rail.policy,
          user: user.getAddress(),
          innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
          classWitnesses: [accountWitness, undefined],
          intentHashes: [intentHash],
          combinedAuthWitness: combinedWitness,
          gate: nameClaimGate(witness),
        })
        await wallet.sendTx(payload, sendOpts)
      }

      // Second use exhausts the allowance (uses 1 -> 0)...
      await wallet.sendTx(await sponsorOnce(31), sendOpts)
      // ...so the next sponsor refuses.
      await expect(wallet.sendTx(await sponsorOnce(32), sendOpts)).rejects.toThrow(
        /allowance exhausted/i,
      )

      // Advance chain time past the window (the sandbox clock warps per block;
      // each mint mines one). Bounded so a stuck clock fails loudly.
      const start = await getChainTimestamp(wallet.node)
      for (let i = 0; i < 12; i++) {
        if ((await getChainTimestamp(wallet.node)) >= start + REFILL_SECONDS) break
        await mintTokensToPrivate(token, wallet, recipient, 1n, {
          from: admin.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        })
      }
      expect(await getChainTimestamp(wallet.node)).toBeGreaterThanOrEqual(start + REFILL_SECONDS)

      // The refill grants a fresh allowance (2 -> this use leaves 1).
      await wallet.sendTx(await sponsorOnce(33), sendOpts)
      const uses = await fpc2Contract.methods
        .get_subscription_uses(user.getAddress(), fpc2Rail.railId)
        .simulate({ from: user.getAddress() })
      expect(Number(uses.result)).toBe(railMaxTx(fpc2, fpc2Rail) - 1)
    },
    TIMEOUT * 3,
  )

  it(
    "keeps a second rail's subscription, allowance and one-shot claim separate from the first",
    async () => {
      // The user is subscribed to the open rail by now. The second rail of the SAME deployment
      // knows nothing about that: its note does not exist yet, its allowance is its own, and its
      // one-subscription nullifier is a different one.
      expect(
        Boolean(
          (
            await fpcContract.methods
              .has_subscription(user.getAddress(), sponsoredRail.railId)
              .simulate({ from: user.getAddress() })
          ).result,
        ),
      ).toBe(true)
      expect(
        Boolean(
          (
            await fpcContract.methods
              .has_subscription(user.getAddress(), singleShotRail.railId)
              .simulate({ from: user.getAddress() })
          ).result,
        ),
      ).toBe(false)

      const subscribeToSingleShot = async () => {
        const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
        return buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: singleShotRail.railId,
          policy: singleShotRail.policy,
          user: user.getAddress(),
          innerCalls: [(await token.methods.noop().request()).calls[0]!],
          gate: nameClaimGate(witness),
        })
      }
      const singleShotSendOpts = {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        fee: claimFpcSponsoredFee(singleShotRail.policy, []),
      }

      // The same claim admits the same identity on the second rail: one witness, one subscription
      // per rail.
      const openUsesBefore = Number(
        (
          await fpcContract.methods
            .get_subscription_uses(user.getAddress(), sponsoredRail.railId)
            .simulate({ from: user.getAddress() })
        ).result,
      )
      await wallet.sendTx(await subscribeToSingleShot(), singleShotSendOpts)

      // Its single use went to the subscribe itself, and the open rail's allowance never moved.
      expect(
        Number(
          (
            await fpcContract.methods
              .get_subscription_uses(user.getAddress(), singleShotRail.railId)
              .simulate({ from: user.getAddress() })
          ).result,
        ),
      ).toBe(railMaxTx(fpc, singleShotRail) - 1)
      expect(
        Number(
          (
            await fpcContract.methods
              .get_subscription_uses(user.getAddress(), sponsoredRail.railId)
              .simulate({ from: user.getAddress() })
          ).result,
        ),
      ).toBe(openUsesBefore)

      // Subscribing to the same rail twice replays that rail's spent nullifier.
      await expect(
        wallet.sendTx(await subscribeToSingleShot(), singleShotSendOpts),
      ).rejects.toThrow()

      // `refill_period` 0: the rail's first allowance was its only one.
      await expect(
        wallet.sendTx(
          await buildClaimSponsorPayload({
            fpcAddress: fpc.fpcAddress,
            fpcArtifact: fpc.fpcArtifact,
            railId: singleShotRail.railId,
            policy: singleShotRail.policy,
            user: user.getAddress(),
            innerCalls: [(await token.methods.noop().request()).calls[0]!],
          }),
          singleShotSendOpts,
        ),
      ).rejects.toThrow(/allowance exhausted/i)
    },
    TIMEOUT * 2,
  )

  describe("registration-gated rail", () => {
    let msgUser: ObsidionAccount
    let msgProvider: EcdsaK256AlphaAuthProvider
    let msgSecret: Fr
    let msgRegistrant: TestRegistrant
    let msgLeafIndex: bigint

    const sendOptsFor = (account: ObsidionAccount, rail: ClaimFpcRailPolicy, flavor?: string) => ({
      from: NO_FROM,
      sendMessagesAs: account.getAddress(),
      additionalScopes: [account.getAddress()],
      fee: flavor ? sponsoredFeeFor(rail.policy, flavor) : claimFpcSponsoredFee(rail.policy, []),
    })

    it(
      "onboards a user on the portal's message plus their binding, with setup and a transfer",
      async () => {
        // No NameClaim anywhere: what admits this user is one L1->L2 message the pinned portal
        // sent about their L1 account, plus that account's signature over this L2 address. Same
        // batch as the NameClaim subscribe above, so the two measurements differ by the gate alone.
        const fresh = await freshFundedUser()
        msgUser = fresh.account
        msgProvider = fresh.provider
        msgSecret = fresh.secret
        expect(await msgUser.getIsInitialized()).toBe(false)

        msgRegistrant = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(msgRegistrant)
        msgLeafIndex = leafIndex

        const { call, intentHashes, combinedWitness } = await buildSponsoredTransfer(
          msgUser,
          msgProvider,
          1,
          TRANSFER_AMOUNT,
        )
        const [pubKeyX, pubKeyY] = await msgProvider.getPubkeys()
        const setupCall = (
          await Contract.at(msgUser.getAddress(), accountArtifact, wallet)
            .methods.entrypoint_setup_intents_only(
              padIntentHashes(intentHashes),
              Array.from(pubKeyX),
              Array.from(pubKeyY),
            )
            .request()
        ).calls[0]!

        const payload = await buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: messageRail.railId,
          policy: messageRail.policy,
          user: msgUser.getAddress(),
          innerCalls: [setupCall, call],
          classWitnesses: [await classWitnessFor(await msgUser.getContractInstance()), undefined],
          intentHashes,
          combinedAuthWitness: combinedWitness,
          gate: await registrationGate(msgUser.getAddress(), msgRegistrant, { leafIndex }),
        })

        const flavor = "subscribe[registration,account_setup,test_token.transfer]"
        await wallet.sendTx(
          payload,
          withClaimFpcGasRecord(flavor, payload, sendOptsFor(msgUser, messageRail, flavor)),
        )

        expect(await msgUser.getIsInitialized()).toBe(true)
        const uses = await fpcContract.methods
          .get_subscription_uses(msgUser.getAddress(), messageRail.railId)
          .simulate({ from: msgUser.getAddress() })
        expect(Number(uses.result)).toBe(railMaxTx(fpc, messageRail) - 1)
      },
      TIMEOUT * 2,
    )

    it(
      "onboards a user whose first batch is the account setup alone",
      async () => {
        // The bare shape: nothing rides the batch but the account's own setup, so the whole tx is
        // the entrypoint overhead plus the gate plus that one call — what the gas inventory
        // differences the gate's cost out of.
        const fresh = await freshFundedUser()
        const registrant = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(registrant)
        // Nothing but the setup rides the batch, so the account authorizes no intents at all.
        const intents: Fr[] = []
        const [pubKeyX, pubKeyY] = await fresh.provider.getPubkeys()
        const setupCall = (
          await Contract.at(fresh.account.getAddress(), accountArtifact, wallet)
            .methods.entrypoint_setup_intents_only(
              padIntentHashes(intents),
              Array.from(pubKeyX),
              Array.from(pubKeyY),
            )
            .request()
        ).calls[0]!

        const payload = await buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: messageRailAlt.railId,
          policy: messageRailAlt.policy,
          user: fresh.account.getAddress(),
          innerCalls: [setupCall],
          classWitnesses: [await classWitnessFor(await fresh.account.getContractInstance())],
          intentHashes: intents,
          combinedAuthWitness: await fresh.provider.createAuthWit(
            await computeIntentsOnlySignatureHash(intents),
          ),
          gate: await registrationGate(fresh.account.getAddress(), registrant, { leafIndex }),
        })

        const flavor = "subscribe[registration,account_setup]"
        await wallet.sendTx(
          payload,
          withClaimFpcGasRecord(
            flavor,
            payload,
            sendOptsFor(fresh.account, messageRailAlt, flavor),
          ),
        )
        expect(await fresh.account.getIsInitialized()).toBe(true)
      },
      TIMEOUT * 2,
    )

    it(
      "refuses to spend the same message on a second registration-gated rail",
      async () => {
        // The other rail's one-subscription nullifier is untouched, so only the Inbox's own
        // consumption nullifier can stop this — which is what makes a message single-use.
        await expect(
          wallet.sendTx(
            await buildClaimSubscribePayload({
              fpcAddress: fpc.fpcAddress,
              fpcArtifact: fpc.fpcArtifact,
              railId: messageRailAlt.railId,
              policy: messageRailAlt.policy,
              user: msgUser.getAddress(),
              innerCalls: [(await token.methods.noop().request()).calls[0]!],
              gate: await registrationGate(msgUser.getAddress(), msgRegistrant, {
                leafIndex: msgLeafIndex,
              }),
            }),
            sendOptsFor(msgUser, messageRailAlt),
          ),
        ).rejects.toThrow()
      },
      TIMEOUT,
    )

    it(
      "refuses a message sent by an L1 address other than the pinned portal",
      async () => {
        // The content is not a secret — anyone willing to pay L1 gas can put it in the Inbox. The
        // pinned sender is the whole difference between that and a real attestation.
        const stranger = await freshFundedUser()
        const registrant = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(registrant, 0)
        await expect(
          wallet.sendTx(
            await buildClaimSubscribePayload({
              fpcAddress: fpc.fpcAddress,
              fpcArtifact: fpc.fpcArtifact,
              railId: messageRailAlt.railId,
              policy: messageRailAlt.policy,
              user: stranger.account.getAddress(),
              innerCalls: [(await token.methods.noop().request()).calls[0]!],
              gate: await registrationGate(stranger.account.getAddress(), registrant, {
                leafIndex,
              }),
            }),
            sendOptsFor(stranger.account, messageRailAlt),
          ),
        ).rejects.toThrow()
      },
      TIMEOUT * 2,
    )

    it(
      "refuses a message about an L1 account the caller's key does not derive",
      async () => {
        // The gate derives the owner from the bootstrap key it is handed, so pointing a subscribe
        // at someone else's leaf recomputes a different content and the leaf is not in the tree.
        const claimant = await freshFundedUser()
        const other = makeTestRegistrant()
        const mine = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(other)
        await expect(
          wallet.sendTx(
            await buildClaimSubscribePayload({
              fpcAddress: fpc.fpcAddress,
              fpcArtifact: fpc.fpcArtifact,
              railId: messageRailAlt.railId,
              policy: messageRailAlt.policy,
              user: claimant.account.getAddress(),
              innerCalls: [(await token.methods.noop().request()).calls[0]!],
              gate: await registrationGate(claimant.account.getAddress(), mine, { leafIndex }),
            }),
            sendOptsFor(claimant.account, messageRailAlt),
          ),
        ).rejects.toThrow()
      },
      TIMEOUT * 2,
    )

    it(
      "refuses registration witnesses on a rail whose gate is the NameClaim",
      async () => {
        // A rail's gate is its config's, not the caller's: the witnesses ride as a hash, and the
        // gate the selector names is the one that has to make sense of them.
        const stranger = await freshFundedUser()
        await expect(
          wallet.sendTx(
            await buildClaimSubscribePayload({
              fpcAddress: fpc.fpcAddress,
              fpcArtifact: fpc.fpcArtifact,
              railId: sponsoredRail.railId,
              policy: sponsoredRail.policy,
              user: stranger.account.getAddress(),
              innerCalls: [(await token.methods.noop().request()).calls[0]!],
              gate: await registrationGate(stranger.account.getAddress(), msgRegistrant, {
                leafIndex: msgLeafIndex,
              }),
            }),
            sendOptsFor(stranger.account, sponsoredRail),
          ),
        ).rejects.toThrow()
      },
      TIMEOUT,
    )

    it(
      "refuses a binding the message owner's key did not sign, then admits the one it did",
      async () => {
        // Every message witness is public, and so is the bootstrap PUBKEY. This is the batch a
        // stranger can build from them: the owner's real message, their own L2 address, and a
        // binding signed by a key they actually hold. Only the bootstrap key's signature over the
        // address being subscribed admits anybody, which is the whole of what the message does not
        // say.
        const { leafIndex } = await deliverRegistrationMessage(msgRegistrant)
        const noop = (await token.methods.noop().request()).calls[0]!
        const common = {
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: messageRailAlt.railId,
          policy: messageRailAlt.policy,
          user: msgUser.getAddress(),
          innerCalls: [noop],
        }
        await expect(
          wallet.sendTx(
            await buildClaimSubscribePayload({
              ...common,
              gate: await registrationGate(
                msgUser.getAddress(),
                msgRegistrant,
                { leafIndex },
                {
                  signBindingWith: makeTestRegistrant().bootstrapPk,
                },
              ),
            }),
            sendOptsFor(msgUser, messageRailAlt),
          ),
        ).rejects.toThrow()

        // The same batch with the owner's own signature: no account call, no authwit, nothing but
        // the witnesses — the shape an account subscribes with after an FPC redeploy.
        await wallet.sendTx(
          await buildClaimSubscribePayload({
            ...common,
            gate: await registrationGate(msgUser.getAddress(), msgRegistrant, { leafIndex }),
          }),
          sendOptsFor(msgUser, messageRailAlt),
        )
        expect(
          Boolean(
            (
              await fpcContract.methods
                .has_subscription(msgUser.getAddress(), messageRailAlt.railId)
                .simulate({ from: msgUser.getAddress() })
            ).result,
          ),
        ).toBe(true)
      },
      TIMEOUT * 2,
    )

    it(
      "sponsors from a fresh PXE that re-synced the note, with no new message",
      async () => {
        // The phone-in-the-ocean case. The note delivers `onchain_unconstrained`, and the rail's
        // witnesses were public to begin with, so a wallet rebuilt from the master secret alone
        // keeps its subscription — the spent message is neither needed nor re-consumable.
        const freshWallet = await ObsidionWalletTest.create(wallet.node, {
          dataDirectory: `pxe-registration-resync-${Date.now()}`,
        })
        try {
          // `createObsidionAccount` registers the account through the ContractService singleton's
          // PXE, so the singleton has to point at the new one or the account lands in the old PXE
          // and nothing it owns is ever discovered.
          repointContractService(freshWallet.pxe)
          const restored = await freshWallet.createObsidionAccount(msgSecret, msgProvider)
          expect(restored.getAddress().toString()).toBe(msgUser.getAddress().toString())
          await freshWallet.registerContract(
            (await wallet.node.getContract(fpc.fpcAddress))!,
            fpc.fpcArtifact,
          )
          await freshWallet.registerContract(
            (await wallet.node.getContract(token.address))!,
            token.artifact,
          )
          await freshWallet.pxe.sync()

          // Discovery alone, before spending anything: the note is back from chain data.
          expect(
            Boolean(
              (
                await ClaimFPCContract.at(fpc.fpcAddress, fpc.fpcArtifact, freshWallet)
                  .methods.has_subscription(restored.getAddress(), messageRail.railId)
                  .simulate({ from: restored.getAddress() })
              ).result,
            ),
          ).toBe(true)

          const usesBefore = Number(
            (
              await fpcContract.methods
                .get_subscription_uses(msgUser.getAddress(), messageRail.railId)
                .simulate({ from: msgUser.getAddress() })
            ).result,
          )
          await freshWallet.sendTx(
            await buildClaimSponsorPayload({
              fpcAddress: fpc.fpcAddress,
              fpcArtifact: fpc.fpcArtifact,
              railId: messageRail.railId,
              policy: messageRail.policy,
              user: restored.getAddress(),
              innerCalls: [(await token.methods.noop().request()).calls[0]!],
            }),
            sendOptsFor(restored, messageRail),
          )

          const usesAfter = Number(
            (
              await fpcContract.methods
                .get_subscription_uses(msgUser.getAddress(), messageRail.railId)
                .simulate({ from: msgUser.getAddress() })
            ).result,
          )
          expect(usesBefore - usesAfter).toBe(1)
        } finally {
          repointContractService(wallet.pxe)
        }
      },
      TIMEOUT * 3,
    )
  })

  it(
    "refuses a subscribe whose gate admits a different L2 address",
    async () => {
      // The gate attests about the address its witnesses cover, and `subscribe` mints for the
      // address the batch names. Forge the pair apart — a gate receipt for one L2 address, a
      // subscribe for another — and the entrypoint refuses. Without that check, anyone seeing a
      // claim (public on L1) could mint a subscription for their own address.
      const other = await wallet.createObsidionAccount(Fr.random(), userAuthProvider)
      const { witness } = await makeNameClaimWitness(other.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const forOther = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: singleShotRail.railId,
        policy: singleShotRail.policy,
        user: other.getAddress(),
        innerCalls: [(await token.methods.noop().request()).calls[0]!],
        gate: nameClaimGate(witness),
      })

      // The gate's witnesses ride the tx as a hash, so rewriting the entrypoint's own `user` field
      // leaves the receipt attesting about `other`.
      const entrypointCall = forOther.calls[0]!
      const rewritten = entrypointCall.args.map((arg) =>
        arg.equals(other.getAddress().toField()) ? user.getAddress().toField() : arg,
      )
      expect(rewritten.filter((arg, i) => !arg.equals(entrypointCall.args[i]!))).toHaveLength(1)
      const forged = new ExecutionPayload(
        [FunctionCall.from({ ...entrypointCall, args: rewritten })],
        forOther.authWitnesses,
        forOther.capsules,
        forOther.extraHashedArgs,
        forOther.feePayer,
      )

      await expect(
        wallet.sendTx(forged, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress(), other.getAddress()],
          fee: claimFpcSponsoredFee(singleShotRail.policy, []),
        }),
      ).rejects.toThrow(/gate admits a different user/i)
    },
    TIMEOUT,
  )

  it(
    "refuses a rail whose gate selector is not one of the contract's gates",
    async () => {
      // A rail is only as good as its configured selector: `subscribe` dispatches whatever the
      // config names, and anything that is not a gate cannot produce a receipt.
      const notAGate = await makeTestClaimFpcConfig([openRailSpec({ maxTx: 2 })])
      notAGate.config.rails[0]!.gate_selector = new Fr(0xdeadbeefn)
      const brokenFpc = await setupClaimFPC(wallet, admin, sponsoredFeePaymentMethod, notAGate)
      const brokenRail = fixtureRail(brokenFpc, TEST_RAIL_REGISTERED)
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      await expect(
        (async () => {
          const payload = await buildClaimSubscribePayload({
            fpcAddress: brokenFpc.fpcAddress,
            fpcArtifact: brokenFpc.fpcArtifact,
            railId: brokenRail.railId,
            policy: brokenRail.policy,
            user: user.getAddress(),
            innerCalls: [(await token.methods.noop().request()).calls[0]!],
            gate: nameClaimGate(witness),
          })
          return wallet.sendTx(payload, {
            from: NO_FROM,
            sendMessagesAs: user.getAddress(),
            additionalScopes: [user.getAddress()],
            fee: claimFpcSponsoredFee(brokenRail.policy, []),
          })
        })(),
      ).rejects.toThrow()
    },
    TIMEOUT,
  )

  it(
    "sponsors a bare authorize_intents batch (the account call's standalone measurement)",
    async () => {
      // A minimal one-call batch: authorizes an intent nothing consumes. Real shape for
      // pre-authorizing a later tx, and the gas recorder's standalone datum for
      // authorize_intents (whole tx minus the computed base = the call's marginal).
      const intentHash = Fr.random()
      const combinedWitness = await userAuthProvider.createAuthWit(
        await computeIntentsOnlySignatureHash([intentHash]),
      )
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash)],
        classWitnesses: [accountWitness],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
      })
      const usesBefore = Number(
        (
          await fpcContract.methods
            .get_subscription_uses(user.getAddress(), sponsoredRail.railId)
            .simulate({ from: user.getAddress() })
        ).result,
      )
      const flavor = "sponsor[authorize_intents]"
      await wallet.sendTx(
        payload,
        withClaimFpcGasRecord(flavor, payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress()],
          fee: sponsoredFeeFor(sponsoredRail.policy, flavor),
        }),
      )
      const usesAfter = Number(
        (
          await fpcContract.methods
            .get_subscription_uses(user.getAddress(), sponsoredRail.railId)
            .simulate({ from: user.getAddress() })
        ).result,
      )
      expect(usesBefore - usesAfter).toBe(1)
    },
    TIMEOUT,
  )

  it(
    "charges exactly CLAIM_FPC_OVERHEAD_GAS for a batch that adds no side effects",
    async () => {
      // A private tx is metered on its side effects, and `noop` emits none — so this tx IS the
      // entrypoint's own overhead: the number the circuit charges once per batch and the deploy
      // config subtracts from measured txs to get per-call marginals. Two things are asserted
      // against the live sandbox: the gas the wallet would cap this tx at, and the side effects
      // that number is computed from.
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user.getAddress(),
        innerCalls: [(await token.methods.noop().request()).calls[0]!],
      })
      let simulated: ClaimFpcMeasuredTx | undefined
      const sent = await wallet.sendTx(
        payload,
        withClaimFpcGasCapture(
          payload,
          {
            from: NO_FROM,
            sendMessagesAs: user.getAddress(),
            additionalScopes: [user.getAddress()],
            fee: claimFpcSponsoredFee(sponsoredRail.policy, []),
          },
          (gas) => {
            simulated = gas
          },
        ),
      )
      expect(simulated).toEqual(claimFpcOverheadGas())

      const txHash = (sent as { receipt: { txHash: TxHash } }).receipt.txHash
      const effect = await wallet.node.getTxEffect(txHash)
      expect(effect, "sponsored tx effect not indexed").toBeDefined()
      const { nullifiers, noteHashes, privateLogs, publicDataWrites, l2ToL1Msgs } = effect!.data
      expect({
        // The tx-request nullifier plus the spent SubscriptionNote.
        nullifiers: nullifiers.length,
        // The refreshed SubscriptionNote and its delivery log.
        noteHashes: noteHashes.length,
        privateLogs: privateLogs.length,
        // The fee payer's balance, written by the private tx base rollup.
        publicDataWrites: publicDataWrites.length,
        l2ToL1Msgs: l2ToL1Msgs.length,
      }).toEqual({
        nullifiers: 2,
        noteHashes: 1,
        privateLogs: 1,
        publicDataWrites: 1,
        l2ToL1Msgs: 0,
      })
      expect(privateLogs[0]!.emittedLength).toBe(SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH)
    },
    TIMEOUT,
  )

  it(
    "sponsors a per-call policy's committed calls and refuses anything else",
    async () => {
      // The whitelist shape, end to end, on its own FPC (the subscription nullifier is siloed per
      // instance, so the same user can subscribe again). Entries are budgeted the way the deploy
      // budgets them — the sdk's inventory gas at the config's fee-per-gas — so this pins the
      // client's inventory declaration against the circuit's summed ceiling; the flat caps that an
      // open policy would use never enter.
      const pricedInventory = (name: string) => {
        const gas = claimFpcCallGas({ name })
        return (BigInt(gas.daGas) + BigInt(gas.l2Gas)) * TEST_MAX_FEE_PER_GAS
      }
      const perCallFpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([
          {
            name: TEST_RAIL_REGISTERED,
            gate: "nameClaim",
            entries: [
              {
                kind: KIND_BY_ADDRESS,
                target: token.address.toField(),
                selector: (await token.methods.transfer.selector()).toField(),
                max_fee: pricedInventory("transfer"),
              },
              {
                kind: KIND_BY_CLASS,
                target: accountWitness.classId,
                selector: (await accountContract.methods.authorize_intents!.selector()).toField(),
                max_fee: pricedInventory("authorize_intents"),
              },
            ],
            maxTx: 2,
          },
        ]),
      )
      const perCallRail = fixtureRail(perCallFpc, TEST_RAIL_REGISTERED)
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        40,
        TRANSFER_AMOUNT,
        perCallFpc.fpcAddress,
      )
      const innerCalls = [await buildAuthorizeIntentsCall(intentHash), call]
      const payload = await buildClaimSubscribePayload({
        fpcAddress: perCallFpc.fpcAddress,
        fpcArtifact: perCallFpc.fpcArtifact,
        railId: perCallRail.railId,
        policy: perCallRail.policy,
        user: user.getAddress(),
        innerCalls,
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        gate: nameClaimGate(witness),
      })
      await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        fee: claimFpcSponsoredFee(perCallRail.policy, innerCalls),
      })
      const uses = await ClaimFPCContract.at(perCallFpc.fpcAddress, perCallFpc.fpcArtifact, wallet)
        .methods.get_subscription_uses(user.getAddress(), perCallRail.railId)
        .simulate({ from: user.getAddress() })
      expect(Number(uses.result)).toBe(railMaxTx(perCallFpc, perCallRail) - 1)

      // Nothing else dispatches: the call has no committed entry, so the builder refuses before
      // simulation — the circuit refuses the same call with `call not whitelisted`.
      await expect(
        buildClaimSponsorPayload({
          fpcAddress: perCallFpc.fpcAddress,
          fpcArtifact: perCallFpc.fpcArtifact,
          railId: perCallRail.railId,
          policy: perCallRail.policy,
          user: user.getAddress(),
          innerCalls: [
            (await token.methods.mint_to_private(user.getAddress(), 1n).request()).calls[0]!,
          ],
        }),
      ).rejects.toThrow(/policy has no entry/i)
    },
    TIMEOUT,
  )

  it(
    "dispatches a PUBLIC call in a sponsored batch",
    async () => {
      // Open sponsorship covers public calls: the FPC enqueues them with the calldata hash the
      // batch carries (`FunctionCall.args_hash` is the calldata hash when `is_public`), and the
      // preimage rides the payload's hashed args so the PXE resolves it. A committed entry could
      // not bind such a call — its function comes from the calldata's first field, not the
      // selector — so only the `ByAny` leaf matches one (config.nr, claimFpcPolicy.test.ts).
      const publicCall = (await token.methods.decimals().request()).calls[0]!
      expect(publicCall.type).toBe("public")
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user.getAddress(),
        innerCalls: [(await token.methods.noop().request()).calls[0]!, publicCall],
      })
      const usesBefore = Number(
        (
          await fpcContract.methods
            .get_subscription_uses(user.getAddress(), sponsoredRail.railId)
            .simulate({ from: user.getAddress() })
        ).result,
      )
      const sent = await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        fee: claimFpcSponsoredFee(sponsoredRail.policy, []),
      })

      // The public leg ran: `executionResult` is the AVM's verdict on the enqueued call (a revert
      // there would show up as "reverted" while the tx still mines), and the batch spent one use.
      const txHash = (sent as { receipt: { txHash: TxHash } }).receipt.txHash
      const receipt = await wallet.node.getTxReceipt(txHash)
      expect(receipt.executionResult).toBe("success")
      const usesAfter = Number(
        (
          await fpcContract.methods
            .get_subscription_uses(user.getAddress(), sponsoredRail.railId)
            .simulate({ from: user.getAddress() })
        ).result,
      )
      expect(usesBefore - usesAfter).toBe(1)
    },
    TIMEOUT,
  )

  it(
    "builds a batch whose call targets the FPC itself, through the ByAny leaf",
    async () => {
      // `ByAny` matches the FPC's own functions, so the builder routes this through that leaf
      // instead of refusing it. Nothing is granted by that: `configure` is one-shot behind
      // PublicImmutable's initialization nullifier, and the entrypoints refuse a dispatched call
      // on `msg_sender must be none`, so neither is reachable however a policy is written.
      const selfCall = (
        await fpcContract.methods.configure(TEST_CLAIM_FPC_PASSWORD, fpc.config).request()
      ).calls[0]!
      await expect(
        buildClaimSponsorPayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: sponsoredRail.railId,
          policy: sponsoredRail.policy,
          user: user.getAddress(),
          innerCalls: [selfCall],
        }),
      ).resolves.toBeDefined()
    },
    TIMEOUT,
  )

  it(
    "rejects a forged policy witness on-chain",
    async () => {
      // Inflate the committed `ByAny` entry's per-batch budget: the client-side matcher accepts
      // it (kind and shape are right), but its leaf does not reproduce the on-chain root.
      const byAnyWitness = sponsoredRail.policy.witnesses[0]!
      const forgedEntry = { ...byAnyWitness.entry, max_fee: byAnyWitness.entry.max_fee * 2n }
      const forgedPolicy = {
        ...sponsoredRail.policy,
        witnesses: [{ ...byAnyWitness, entry: forgedEntry }],
      }
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: forgedPolicy,
        user: user.getAddress(),
        innerCalls: [(await token.methods.noop().request()).calls[0]!],
      })

      await expect(
        wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress()],
          fee: claimFpcSponsoredFee(sponsoredRail.policy, []),
        }),
      ).rejects.toThrow(/invalid policy merkle proof/i)
    },
    TIMEOUT,
  )

  it(
    "rejects a declared fee above the ByAny entry's per-batch budget",
    async () => {
      // A near-zero `ByAny` budget: the flat declaration (the caps at the wallet's priced
      // fee-per-gas) cannot fit inside it, so the private fee assert refuses before proving.
      const tinyFpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig(
          [
            {
              name: TEST_RAIL_REGISTERED,
              gate: "nameClaim",
              entries: [{ ...byAnyEntry(), max_fee: 1n }],
              maxTx: 2,
            },
          ],
          { maxFeePerGas: 1n },
        ),
      )
      const tinyRail = fixtureRail(tinyFpc, TEST_RAIL_REGISTERED)
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const payload = await buildClaimSubscribePayload({
        fpcAddress: tinyFpc.fpcAddress,
        fpcArtifact: tinyFpc.fpcArtifact,
        railId: tinyRail.railId,
        policy: tinyRail.policy,
        user: user.getAddress(),
        innerCalls: [(await token.methods.noop().request()).calls[0]!],
        gate: nameClaimGate(witness),
      })
      await expect(
        wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress()],
          fee: claimFpcSponsoredFee(tinyRail.policy, []),
        }),
      ).rejects.toThrow(/Gas settings exceed whitelist max_fee/i)
    },
    TIMEOUT,
  )

  it(
    "rejects a tampered NameClaim signature",
    async () => {
      const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      const provider2 = new EcdsaK256AlphaAuthProvider(signingKey)
      const user2 = await wallet.createObsidionAccount(Fr.random(), provider2)
      await mintTokensToPrivate(token, wallet, user2.getAddress(), TRANSFER_AMOUNT, {
        from: admin.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      })

      const freshBootstrap = ("0x" + Fr.random().toBuffer().toString("hex")) as Hex
      const { witness } = await makeNameClaimWitness(user2.getAddress(), NAME_HASH, freshBootstrap)
      witness.claimSig[10]! ^= 0xff

      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user2,
        provider2,
        1,
        0n,
      )
      const payload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user2.getAddress(),
        innerCalls: [call],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        gate: nameClaimGate(witness),
      })
      await expect(
        wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user2.getAddress(),
          additionalScopes: [user2.getAddress()],
        }),
      ).rejects.toThrow(/invalid NameClaim signature/i)
    },
    TIMEOUT,
  )

  it(
    "sponsors a DIRECT paylink creation under the ByAny entry, then the link is claimable",
    async () => {
      const PAYLINK_AMOUNT = TRANSFER_AMOUNT
      const untilClaimable = BigInt((await getChainTimestamp(wallet.node)) + 86400)

      // Counterfactual escrow: per-link instances are unknowable in advance; the `ByAny` entry
      // dispatches them like anything else. Deployed with keys from a known secret so the escrow's
      // self-owned note (and its token notes) are discoverable in this shared test PXE.
      const paylinkKeys = await derivePaylinkKeys({ secretKey: Fr.random(), fallbackSecret: Fr.random() })
      const depositArgs = [
        PAYLINK_AMOUNT,
        0n,
        untilClaimable,
        untilClaimable,
        token.address,
        user.getAddress(),
        emptyTransferMeta(),
      ]
      const instance = await getContractInstanceFromInstantiationParams(paylinkArtifact, {
        salt: new Fr(0n),
        publicKeys: paylinkKeys.publicKeys,
      })
      await registerPaylinkContractWithKeys({
        wallet,
        instance,
        artifact: paylinkArtifact,
        keyMaterial: paylinkKeys,
      })

      // The deposit tags the escrow's balance note and the funder's change note as sender = the
      // escrow, so the minting PXE only sees them once the escrow is a tracked sender.
      await wallet.registerSender(instance.address)

      const escrow = Contract.at(instance.address, paylinkArtifact, wallet)
      const depositCall = (await escrow.methods.deposit(...depositArgs).request()).calls[0]!

      // The escrow pulls the funding from the user (deposit's explicit `sender`): the token sees
      // from=user, msg_sender=escrow, and consumes the user's collapsed authwit. Nonce 0 -- the
      // paylink lib hardcodes it.
      const pullInteraction = token.methods.transfer(
        user.getAddress(),
        instance.address,
        PAYLINK_AMOUNT,
        emptyTransferMeta(),
        0,
      )
      const intentHash = await computeAuthWitMessageHash(
        { caller: instance.address, action: pullInteraction },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const combinedWitness = await userAuthProvider.createAuthWit(
        await computeIntentsOnlySignatureHash([intentHash]),
      )

      const paylinkWitness = await classWitnessFor(instance)
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash), depositCall],
        classWitnesses: [accountWitness, paylinkWitness],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
      })

      await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress(), instance.address],
        fee: claimFpcSponsoredFee(sponsoredRail.policy, [
          { name: "authorize_intents" },
          { name: "deposit" },
        ]),
      })

      // The sponsored creation produced a REAL paylink. Claim it SPONSORED too: the batch
      // dispatches claim(recipient) ByClass, and the explicit recipient routes the payout to
      // the claimant instead of msg_sender (the FPC) — what makes claiming sponsorable.
      // The claim is authorized BY the recipient (msg_sender = FPC ≠ recipient consumes the
      // recipient's authwit), so the batch carries authorize_intents over the claim intent —
      // a unique non-empty set (an EMPTY set would collide with any prior empty-intents
      // authorization: the intents-hash slot init nullifies a constant).
      const balanceBefore = (
        await token.methods.balance_of(user.getAddress()).simulate({
          from: user.getAddress(),
        })
      ).result
      const claimInteraction = escrow.methods.claim(
        user.getAddress(),
        Fr.random(),
        emptyTransferMeta(),
      )
      const claimCall = (await claimInteraction.request()).calls[0]!
      const claimIntentHash = await computeAuthWitMessageHash(
        { caller: fpc.fpcAddress, action: claimInteraction },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const claimWitness = await userAuthProvider.createAuthWit(
        await computeIntentsOnlySignatureHash([claimIntentHash]),
      )
      const claimAuthCall = (
        await accountContract.methods
          .authorize_intents(padIntentHashes([claimIntentHash]))
          .request()
      ).calls[0]!
      const claimPayload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user.getAddress(),
        innerCalls: [claimAuthCall, claimCall],
        classWitnesses: [accountWitness, paylinkWitness],
        intentHashes: [claimIntentHash],
        combinedAuthWitness: claimWitness,
      })
      await wallet.sendTx(claimPayload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress(), instance.address],
        fee: claimFpcSponsoredFee(sponsoredRail.policy, [
          { name: "authorize_intents" },
          { name: "claim" },
        ]),
      })

      const balanceAfter = (
        await token.methods.balance_of(user.getAddress()).simulate({
          from: user.getAddress(),
        })
      ).result
      expect(BigInt(balanceAfter) - BigInt(balanceBefore)).toBe(PAYLINK_AMOUNT)
    },
    TIMEOUT,
  )

  it(
    "sponsors an EMAIL paylink creation and its zkJWT claim under the ByAny entry",
    async () => {
      const PAYLINK_AMOUNT = TRANSFER_AMOUNT
      const untilClaimable = BigInt((await getChainTimestamp(wallet.node)) + 86400)

      // The claim's freshness gate rides an enqueued OidcKeyRegistry view — deploy one and
      // allowlist the fixture's (iss, aud, jwk). The proof is bound to THIS run's user, so it is
      // regenerated per run (nargo + bb.js, ~1 min) and never persisted over the shared fixture.
      const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())]).toString()
      const registryServer = new OidcKeyRegistryServer(
        wallet as never,
        admin,
        networkID,
        contractService,
      )
      const registryContract = await registryServer.deployOidcKeyRegistryAndInitialize(
        GOOGLE_CLIENT_ID,
      )
      const fixture = await generateZkJwtFixtureForCaller(user.getAddress().toString(), {
        persist: false,
      })
      await registerFixtureRegistryEntries({
        registryServer,
        contractService,
        wallet,
        oidcKeyRegistryAddress: registryContract.address,
        registryArtifact: await contractService.getArtifactForContract(
          DEFAULT_CONTRACTS.oidcKeyRegistry,
        ),
        deployerAccount: admin,
        fixture,
      })

      // ── Sponsored email deposit (same shape as direct + the registry/vkey binding) ──
      const preEmailHash = Fr.fromHexString(fixture.public_inputs[2]!)
      const paylinkKeys = await derivePaylinkKeys({ secretKey: Fr.random(), fallbackSecret: Fr.random() })
      const depositArgs = [
        PAYLINK_AMOUNT,
        registryContract.address,
        fixtureVkeyHash(fixture),
        preEmailHash,
        0n,
        untilClaimable,
        untilClaimable,
        token.address,
        user.getAddress(),
        emptyTransferMeta(),
      ]
      const instance = await getContractInstanceFromInstantiationParams(emailArtifact, {
        salt: new Fr(0n),
        publicKeys: paylinkKeys.publicKeys,
      })
      await registerPaylinkContractWithKeys({
        wallet,
        instance,
        artifact: emailArtifact,
        keyMaterial: paylinkKeys,
      })
      await wallet.registerSender(instance.address)
      const escrow = Contract.at(instance.address, emailArtifact, wallet)
      const emailWitness = await classWitnessFor(instance)

      const pullInteraction = token.methods.transfer(
        user.getAddress(),
        instance.address,
        PAYLINK_AMOUNT,
        emptyTransferMeta(),
        0,
      )
      const pullIntent = await computeAuthWitMessageHash(
        { caller: instance.address, action: pullInteraction },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const depositPayload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user.getAddress(),
        innerCalls: [
          await buildAuthorizeIntentsCall(pullIntent),
          (await escrow.methods.deposit(...depositArgs).request()).calls[0]!,
        ],
        classWitnesses: [accountWitness, emailWitness],
        intentHashes: [pullIntent],
        combinedAuthWitness: await userAuthProvider.createAuthWit(
          await computeIntentsOnlySignatureHash([pullIntent]),
        ),
      })
      await wallet.sendTx(depositPayload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress(), instance.address],
        fee: claimFpcSponsoredFee(sponsoredRail.policy, [
          { name: "authorize_intents" },
          { name: "deposit" },
        ]),
      })

      // ── Sponsored zkJWT claim: proof bound to the recipient, recipient-authorized ──
      const balanceBefore = (
        await token.methods.balance_of(user.getAddress()).simulate({
          from: user.getAddress(),
        })
      ).result
      const { zkProof } = toZkProofClaimInput(fixture)
      const [, emailHash, , audHash, iat, jwkId, hIss] = zkProof.public_inputs.map((hex) =>
        Fr.fromHexString(hex),
      )
      const claimInteraction = escrow.methods.claim(
        zkProof.vkey,
        zkProof.proof,
        emailHash,
        preEmailHash,
        audHash,
        iat,
        jwkId,
        hIss,
        user.getAddress(),
        Fr.random(),
        emptyTransferMeta(),
      )
      const claimIntentHash = await computeAuthWitMessageHash(
        { caller: fpc.fpcAddress, action: claimInteraction },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const claimPayload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user.getAddress(),
        innerCalls: [
          await buildAuthorizeIntentsCall(claimIntentHash),
          (await claimInteraction.request()).calls[0]!,
        ],
        classWitnesses: [accountWitness, emailWitness],
        intentHashes: [claimIntentHash],
        combinedAuthWitness: await userAuthProvider.createAuthWit(
          await computeIntentsOnlySignatureHash([claimIntentHash]),
        ),
      })
      await wallet.sendTx(claimPayload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress(), instance.address],
        fee: claimFpcSponsoredFee(sponsoredRail.policy, [
          { name: "authorize_intents" },
          { name: "claim" },
        ]),
      })

      const balanceAfter = (
        await token.methods.balance_of(user.getAddress()).simulate({
          from: user.getAddress(),
        })
      ).result
      expect(BigInt(balanceAfter) - BigInt(balanceBefore)).toBe(PAYLINK_AMOUNT)
    },
    // The first zkJWT fixture of a job pays a cold nargo compile (~5 min on a CI runner) before
    // proving; the shared TIMEOUT covers only the warm path.
    TIMEOUT * 3,
  )

  it(
    "sponsors the SPLIT link lifecycle under the OPEN entry (setup, fund, distribute, claim_payout, refund)",
    async () => {
      const POT_AMOUNT = TRANSFER_AMOUNT
      // Roster: the user (creator, slot 0) plus a passive second member; threshold 1 so the
      // creator's off-chain signature pays out.
      const members = [user.getAddress(), recipient]
      const paddedMembers = [...members]
      while (paddedMembers.length < 10) paddedMembers.push(AztecAddress.ZERO)
      const userMaster = Fr.random()
      const { x: pkX, y: pkY } = padSplitSignerPubkeys([
        await derivePotSigningPubkey(userMaster),
        await derivePotSigningPubkey(Fr.random()),
      ])
      const roster = [paddedMembers, pkX, pkY] as const
      const amounts = [POT_AMOUNT, ...Array.from({ length: 9 }, () => 0n)]
      const signedDistribute = async (potAddress: AztecAddress) => {
        const { signature } = await signPotProposal({
          masterSecret: userMaster,
          potAddress,
          chainId: user.getChainId(),
          version: user.getVersion(),
          amounts: amounts.slice(0, 2),
        })
        return buildDistributeSignatures(2, [{ memberIndex: 0, signature }])
      }

      const makeEscrow = async () => {
        const keys = await derivePaylinkKeys({
          secretKey: Fr.random(),
          taggingSecret: Fr.random(),
        })
        const instance = await getContractInstanceFromInstantiationParams(splitArtifact, {
          salt: new Fr(0n),
          publicKeys: keys.publicKeys,
        })
        await registerPaylinkContractWithKeys({
          wallet,
          instance,
          artifact: splitArtifact,
          keyMaterial: keys,
        })
        await wallet.registerSender(instance.address)
        return {
          instance,
          escrow: Contract.at(instance.address, splitArtifact, wallet),
          witness: await classWitnessFor(instance),
        }
      }

      // A split call authorized BY the member: msg_sender is the FPC, so the escrow consumes
      // the member's authwit over the fresh-nonce'd call intent (caller = the FPC).
      const sponsorSplitCall = async (
        target: Awaited<ReturnType<typeof makeEscrow>>,
        interaction: ReturnType<Contract["methods"][string]>,
        opts?: { callAuthwit?: boolean; pullAmount?: bigint; pullNonce?: Fr },
      ) => {
        const intentHashes: Fr[] = []
        if (opts?.callAuthwit !== false) {
          intentHashes.push(
            await computeAuthWitMessageHash(
              { caller: fpc.fpcAddress, action: interaction },
              { chainId: user.getChainId(), version: user.getVersion() },
            ),
          )
        }
        if (opts?.pullAmount !== undefined) {
          // The pull intent hashes over the same `transfer_nonce` the fund call carries.
          const pull = token.methods.transfer(
            user.getAddress(),
            target.instance.address,
            opts.pullAmount,
            emptyTransferMeta(),
            opts.pullNonce ?? 0,
          )
          intentHashes.push(
            await computeAuthWitMessageHash(
              { caller: target.instance.address, action: pull },
              { chainId: user.getChainId(), version: user.getVersion() },
            ),
          )
        }
        // setup takes no authwit; give authorize_intents a unique dummy intent so the
        // intents-hash slot's init nullifier never collides across txs.
        if (intentHashes.length === 0) intentHashes.push(Fr.random())
        const combinedWitness = await userAuthProvider.createAuthWit(
          await computeIntentsOnlySignatureHash(intentHashes),
        )
        const authCall = (
          await accountContract.methods.authorize_intents(padIntentHashes(intentHashes)).request()
        ).calls[0]!
        const innerCalls = [authCall, (await interaction.request()).calls[0]!]
        const payload = await buildClaimSponsorPayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: sponsoredRail.railId,
          policy: sponsoredRail.policy,
          user: user.getAddress(),
          innerCalls,
          classWitnesses: [accountWitness, target.witness],
          intentHashes,
          combinedAuthWitness: combinedWitness,
        })
        await wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress(), target.instance.address],
          fee: claimFpcSponsoredFee(sponsoredRail.policy, innerCalls),
        })
      }

      // ── Link A: the full pay-out path ──
      const untilA = BigInt((await getChainTimestamp(wallet.node)) + 86400)
      const linkA = await makeEscrow()
      await sponsorSplitCall(
        linkA,
        linkA.escrow.methods.setup(...roster, 2, 0, 1, untilA, token.address),
        { callAuthwit: false },
      )
      const nonceA = Fr.random()
      await sponsorSplitCall(
        linkA,
        linkA.escrow.methods.fund(...roster, user.getAddress(), POT_AMOUNT, Fr.random(), nonceA),
        { pullAmount: POT_AMOUNT, pullNonce: nonceA },
      )
      await sponsorSplitCall(
        linkA,
        linkA.escrow.methods.distribute(
          ...roster,
          user.getAddress(),
          amounts,
          await signedDistribute(linkA.instance.address),
          Fr.random(),
        ),
      )
      const balanceBefore = (
        await token.methods.balance_of(user.getAddress()).simulate({ from: user.getAddress() })
      ).result
      await sponsorSplitCall(
        linkA,
        linkA.escrow.methods.claim_payout(...roster, user.getAddress(), Fr.random()),
      )
      const balanceAfter = (
        await token.methods.balance_of(user.getAddress()).simulate({ from: user.getAddress() })
      ).result
      expect(BigInt(balanceAfter) - BigInt(balanceBefore)).toBe(POT_AMOUNT)

      // ── Link B: the post-expiry reclaim path. The short expiry has elapsed by the time the
      // refund proves (each sponsored tx above takes seconds of wall clock). ──
      const untilB = BigInt((await getChainTimestamp(wallet.node)) + 2)
      const linkB = await makeEscrow()
      await sponsorSplitCall(
        linkB,
        linkB.escrow.methods.setup(...roster, 2, 0, 1, untilB, token.address),
        { callAuthwit: false },
      )
      const nonceB = Fr.random()
      await sponsorSplitCall(
        linkB,
        linkB.escrow.methods.fund(...roster, user.getAddress(), POT_AMOUNT, Fr.random(), nonceB),
        { pullAmount: POT_AMOUNT, pullNonce: nonceB },
      )
      const refundBalanceBefore = (
        await token.methods.balance_of(user.getAddress()).simulate({ from: user.getAddress() })
      ).result
      await sponsorSplitCall(
        linkB,
        linkB.escrow.methods.refund(...roster, user.getAddress(), Fr.random()),
      )
      const refundBalanceAfter = (
        await token.methods.balance_of(user.getAddress()).simulate({ from: user.getAddress() })
      ).result
      expect(BigInt(refundBalanceAfter) - BigInt(refundBalanceBefore)).toBe(POT_AMOUNT)
    },
    TIMEOUT,
  )

  afterAll(() => {
    // generateZkJwtFixtureForCaller installs the Google/Apple JWKS fetch interceptor.
    restoreFetch()
  })

  describe("voucher rail: a subscription minted by a gift", () => {
    // Its own FPC: the four rails above fill MAX_RAILS. Rail 0 is an open rail that also commits
    // the gift leaf, rail 1 the voucher rail the gifts land on. Allowance 10 on the open rail: the
    // subscribe burns one, and every gift below burns two (the batch and the use it hands over).
    let vfpc: ClaimFPCFixture
    let vfpcContract: ClaimFPCContract
    let openRail: ClaimFpcRailPolicy
    let voucherRail: ClaimFpcRailPolicy

    /** A gift's note is tagged from the recipient to itself, so the recipient's keys must be in the
     * send's scopes beside the sender's -- the way a paylink create scopes its escrow. */
    const sendAs = (
      who: AztecAddress,
      rail: ClaimFpcRailPolicy,
      flavor?: string,
      recipient?: AztecAddress,
    ) => ({
      from: NO_FROM,
      sendMessagesAs: who,
      additionalScopes: recipient ? [who, recipient] : [who],
      fee: flavor ? sponsoredFeeFor(rail.policy, flavor) : claimFpcSponsoredFee(rail.policy, []),
    })

    const usesOf = async (who: AztecAddress, rail: ClaimFpcRailPolicy): Promise<number> =>
      Number(
        (await vfpcContract.methods.get_subscription_uses(who, rail.railId).simulate({ from: who }))
          .result,
      )

    const holdsNote = async (who: AztecAddress, rail: ClaimFpcRailPolicy): Promise<boolean> =>
      Boolean(
        (await vfpcContract.methods.has_subscription(who, rail.railId).simulate({ from: who }))
          .result,
      )

    /** A gift as a batch carries it: one `BY_SELF` call into the FPC and nothing else. `sender` is
     * the batch's `user`; `from` is whose note the gift pops. */
    async function giftPayload(
      sender: AztecAddress,
      from: AztecAddress,
      fromRail: ClaimFpcRailPolicy,
      to: AztecAddress,
      toRail: ClaimFpcRailPolicy,
    ): Promise<ExecutionPayload> {
      // The typed binding omits `#[only_self]` functions; the artifact still has them.
      const call = (
        await Contract.at(vfpc.fpcAddress, vfpc.fpcArtifact, wallet).methods.gift_voucher!(
          from,
          fromRail.railId,
          to,
          toRail.railId,
        ).request()
      ).calls[0]!
      return buildClaimSponsorPayload({
        fpcAddress: vfpc.fpcAddress,
        fpcArtifact: vfpc.fpcArtifact,
        railId: fromRail.railId,
        policy: fromRail.policy,
        user: sender,
        innerCalls: [call],
        classWitnesses: [undefined],
      })
    }

    /** The suite's user hands one use of their open-rail allowance to `to`. */
    async function gift(to: AztecAddress): Promise<void> {
      const me = user.getAddress()
      const payload = await giftPayload(me, me, openRail, to, voucherRail)
      const flavor = "sponsor[claim_fpc.gift_voucher]"
      await wallet.sendTx(
        payload,
        withClaimFpcGasRecord(flavor, payload, sendAs(me, openRail, flavor, to)),
      )
    }

    /** A holder spends a voucher on a transfer: no gate, no note of their own. The first batch
     * carries the account's setup, the open policy admitting it like any other call. */
    async function spendVoucher(
      holder: ObsidionAccount,
      provider: EcdsaK256AlphaAuthProvider,
      nonce: number,
    ): Promise<void> {
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        holder,
        provider,
        nonce,
        TRANSFER_AMOUNT,
        vfpc.fpcAddress,
      )
      const account = Contract.at(holder.getAddress(), accountArtifact, wallet)
      const first = !(await holder.getIsInitialized())
      const [pubKeyX, pubKeyY] = await provider.getPubkeys()
      const accountCall = first
        ? account.methods.entrypoint_setup_intents_only(
            padIntentHashes([intentHash]),
            Array.from(pubKeyX),
            Array.from(pubKeyY),
          )
        : account.methods.authorize_intents(padIntentHashes([intentHash]))
      const payload = await buildClaimSponsorPayload({
        fpcAddress: vfpc.fpcAddress,
        fpcArtifact: vfpc.fpcArtifact,
        railId: voucherRail.railId,
        policy: voucherRail.policy,
        user: holder.getAddress(),
        innerCalls: [(await accountCall.request()).calls[0]!, call],
        classWitnesses: [await classWitnessFor(await holder.getContractInstance()), undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
      })
      // Only the setup shape is new to the table; the follow-up shape is the suite's own row.
      const flavor = first
        ? "sponsor[account_setup,test_token.transfer]"
        : "sponsor[authorize_intents,test_token.transfer]"
      const opts = sendAs(holder.getAddress(), voucherRail, flavor)
      await wallet.sendTx(payload, first ? withClaimFpcGasRecord(flavor, payload, opts) : opts)
    }

    beforeAll(async () => {
      // Both rails carry the shipped open policy: one BY_ANY leaf, no gift leaf. Gifting works
      // here because BY_ANY reaches the FPC's own `#[only_self]` functions like any other target.
      vfpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([openRailSpec({ maxTx: 10 }), voucherRailSpec()]),
      )
      openRail = fixtureRail(vfpc, TEST_RAIL_REGISTERED)
      voucherRail = fixtureRail(vfpc, TEST_RAIL_VOUCHER)
      vfpcContract = ClaimFPCContract.at(vfpc.fpcAddress, vfpc.fpcArtifact, wallet)

      // The gifter: the suite's user, subscribed on this FPC's open rail with a transfer. The
      // subscription nullifier is siloed per instance, so the same NameClaim opens it here too.
      // The account call is the setup variant when this block runs alone, before the first test.
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        500,
        TRANSFER_AMOUNT,
        vfpc.fpcAddress,
      )
      const [pubKeyX, pubKeyY] = await userAuthProvider.getPubkeys()
      const accountCall = (await user.getIsInitialized())
        ? await buildAuthorizeIntentsCall(intentHash)
        : (
            await accountContract.methods
              .entrypoint_setup_intents_only(
                padIntentHashes([intentHash]),
                Array.from(pubKeyX),
                Array.from(pubKeyY),
              )
              .request()
          ).calls[0]!
      const payload = await buildClaimSubscribePayload({
        fpcAddress: vfpc.fpcAddress,
        fpcArtifact: vfpc.fpcArtifact,
        railId: openRail.railId,
        policy: openRail.policy,
        user: user.getAddress(),
        innerCalls: [accountCall, call],
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        gate: nameClaimGate(witness),
      })
      await wallet.sendTx(payload, sendAs(user.getAddress(), openRail))
    }, TIMEOUT * 2)

    it(
      "hands one use to an address that never subscribed, which spends it once",
      async () => {
        const before = await usesOf(user.getAddress(), openRail)
        const { account: holder, provider } = await freshFundedUser()
        expect(await holdsNote(holder.getAddress(), voucherRail)).toBe(false)

        await gift(holder.getAddress())

        // The batch and the use it handed over.
        expect(await usesOf(user.getAddress(), openRail)).toBe(before - 2)
        expect(await holdsNote(holder.getAddress(), voucherRail)).toBe(true)
        expect(await usesOf(holder.getAddress(), voucherRail)).toBe(1)
        expect(await holdsNote(holder.getAddress(), openRail)).toBe(false)

        // The voucher pays the holder's first tx, account setup included.
        expect(await holder.getIsInitialized()).toBe(false)
        await spendVoucher(holder, provider, 1)
        expect(await holder.getIsInitialized()).toBe(true)
        expect(await usesOf(holder.getAddress(), voucherRail)).toBe(0)

        // Spent for good: the rail never refills.
        await expect(spendVoucher(holder, provider, 2)).rejects.toThrow(/allowance exhausted/i)
      },
      TIMEOUT * 3,
    )

    it(
      "refuses a gift into a rail that refills",
      async () => {
        // A note on a refilling rail would grow into that rail's whole allowance in the
        // recipient's hands; the open rail is the one rail here that refills.
        const { account: other } = await freshFundedUser()
        const me = user.getAddress()
        const payload = await giftPayload(me, me, openRail, other.getAddress(), openRail)
        await expect(
          wallet.sendTx(payload, sendAs(me, openRail, undefined, other.getAddress())),
        ).rejects.toThrow(/gifted rail must not refill/i)
      },
      TIMEOUT,
    )

    it(
      "pops the note of the address the gift names, so an address without one cannot be the source",
      async () => {
        const { account: other } = await freshFundedUser()
        const me = user.getAddress()
        const payload = await giftPayload(me, other.getAddress(), openRail, me, voucherRail)
        await expect(
          wallet.sendTx(payload, sendAs(me, openRail, undefined, other.getAddress())),
        ).rejects.toThrow(/No active subscription/i)
      },
      TIMEOUT,
    )

    it(
      "admits no subscription: a subscribe on the voucher rail is refused outright",
      async () => {
        const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
          user,
          userAuthProvider,
          501,
          TRANSFER_AMOUNT,
          vfpc.fpcAddress,
        )
        const payload = await buildClaimSubscribePayload({
          fpcAddress: vfpc.fpcAddress,
          fpcArtifact: vfpc.fpcArtifact,
          railId: voucherRail.railId,
          policy: voucherRail.policy,
          user: user.getAddress(),
          innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
          classWitnesses: [accountWitness, undefined],
          intentHashes: [intentHash],
          combinedAuthWitness: combinedWitness,
          gate: noGate(),
        })
        await expect(
          wallet.sendTx(payload, sendAs(user.getAddress(), voucherRail)),
        ).rejects.toThrow(/rail admits no subscriptions/i)
      },
      TIMEOUT,
    )

    it(
      "cannot mint a voucher out of the voucher that pays for the batch",
      async () => {
        // The batch spends the holder's only note before the gift runs, so the gift finds a note
        // with nothing left: a voucher hands itself on only from a second note, never from thin air.
        const { account: holder } = await freshFundedUser()
        await gift(holder.getAddress())
        const { account: next } = await freshFundedUser()
        const me = holder.getAddress()
        const payload = await giftPayload(me, me, voucherRail, next.getAddress(), voucherRail)
        await expect(
          wallet.sendTx(payload, sendAs(me, voucherRail, undefined, next.getAddress())),
        ).rejects.toThrow(/allowance exhausted/i)
      },
      TIMEOUT * 2,
    )

    it(
      "stacks several gifts as several notes, each one batch",
      async () => {
        const { account: holder, provider } = await freshFundedUser()
        await gift(holder.getAddress())
        await gift(holder.getAddress())
        expect(await usesOf(holder.getAddress(), voucherRail)).toBe(2)

        await spendVoucher(holder, provider, 1)
        expect(await usesOf(holder.getAddress(), voucherRail)).toBe(1)
        await spendVoucher(holder, provider, 2)
        expect(await usesOf(holder.getAddress(), voucherRail)).toBe(0)
        await expect(spendVoucher(holder, provider, 3)).rejects.toThrow(/allowance exhausted/i)
      },
      TIMEOUT * 5,
    )
  })
})
