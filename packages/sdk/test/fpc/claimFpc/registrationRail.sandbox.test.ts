/**
 * ClaimFPC e2e: the four-rail test FPC's registration-gated rails, where onboarding rides the
 * portal's L1->L2 message.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { NO_FROM, BaseAccount } from "@aztec-labs/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { FunctionCall, type ContractArtifact } from "@aztec-labs/stdlib/abi"
import { ExecutionPayload, type TxHash } from "@aztec-labs/stdlib/tx"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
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
import type { PXE } from "@aztec-labs/pxe/server"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { OidcKeyRegistryServer } from "../../../src/services/oidc/OidcKeyRegistryServer.js"
import { claimFpcRegistrationSubscribed } from "../../../src/services/migration/migrationBootstrap.js"
import { bootstrapKeyProof } from "../../../src/feePaymentMethod/claimFpc/bootstrapKeyWitness.js"
import { GOOGLE_CLIENT_ID, restoreFetch } from "../../utils/index.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
} from "../../utils/jwt/zkJwtFixtureHelpers.js"
import { generateZkJwtFixtureForCaller } from "../../utils/jwt/generateZkJwtFixture.js"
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
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
} from "../../../src/feePaymentMethod/index.js"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import {
  TIMEOUT,
  deployTestToken,
  getChainTimestamp,
  mintTokensToPrivate,
} from "../../utils/index.js"
import { setupTest } from "../../utils/helper.js"
import { waitForSandboxL1ToL2Message } from "../../../src/utils/helper.js"
import {
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
} from "../../../src/services/paylink/escrow/paylinkKeys.js"
import {
  linkAnnounceInteraction,
  LinkKind,
  randomLinkKey,
} from "../../../src/services/paylink/link/linkLocator.js"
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
} from "../../utils/claimFpc/claimFpcFixture.js"
import { withClaimFpcGasCapture, withClaimFpcGasRecord } from "../../utils/claimFpc/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../../utils/claimFpc/claimFpcShapes.js"
import { emptyTransferMeta } from "@obsidion/core/constants"
import {
  BOOTSTRAP_PK,
  NAME_HASH,
  TRANSFER_AMOUNT,
  buildAuthorizeIntentsCall,
  buildSponsoredTransfer,
  deliverRegistrationMessage,
  freshFundedUser,
  intentsAuthWitHash,
  railMaxTx,
  repointContractService,
  s,
  setupClaimFpcSuite,
  transferInteraction,
} from "./suite.js"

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

  beforeAll(async () => {
    await setupClaimFpcSuite({ fourRailFpc: true })
    ;({
      wallet,
      admin,
      sponsoredFeePaymentMethod,
      recipient,
      user,
      userAuthProvider,
      token,
      fpc,
      fpcContract,
      paylinkArtifact,
      emailArtifact,
      accountArtifact,
      accountContract,
      accountWitness,
      sponsoredRail,
      singleShotRail,
      messageRail,
      messageRailAlt,
      contractService,
      inboxAddress,
      rollupVersion,
      portalL1,
    } = s)
  }, TIMEOUT)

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
      "onboards a user on the portal's message plus their key proof, with a transfer",
      async () => {
        // No NameClaim anywhere: what admits this user is one L1->L2 message the pinned portal
        // sent about their bootstrap key, plus a proof that they hold that key. Same batch as the
        // NameClaim subscribe above, so the two measurements differ by the gate alone.
        const fresh = await freshFundedUser()
        msgUser = fresh.account
        msgProvider = fresh.provider
        msgSecret = fresh.secret

        msgRegistrant = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(msgRegistrant)
        msgLeafIndex = leafIndex

        const { call, intentHashes, combinedWitness } = await buildSponsoredTransfer(
          msgUser,
          msgProvider,
          1,
          TRANSFER_AMOUNT,
        )
        const authorizeCall = (
          await Contract.at(msgUser.getAddress(), accountArtifact, wallet).methods
            .authorize_intents!(padIntentHashes(intentHashes)).request()
        ).calls[0]!

        const payload = await buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: messageRail.railId,
          policy: messageRail.policy,
          user: msgUser.getAddress(),
          innerCalls: [authorizeCall, call],
          classWitnesses: [await classWitnessFor(await msgUser.getContractInstance()), undefined],
          intentHashes,
          combinedAuthWitness: combinedWitness,
          gate: registrationGate(msgRegistrant, { leafIndex }),
        })

        const flavor = "subscribe[registration,authorize_intents,test_token.transfer]"
        await wallet.sendTx(
          payload,
          withClaimFpcGasRecord(flavor, payload, sendOptsFor(msgUser, messageRail, flavor)),
        )

        const uses = await fpcContract.methods
          .get_subscription_uses(msgUser.getAddress(), messageRail.railId)
          .simulate({ from: msgUser.getAddress() })
        expect(Number(uses.result)).toBe(railMaxTx(fpc, messageRail) - 1)
      },
      TIMEOUT * 2,
    )

    it(
      "onboards a user whose first batch is the account authorizing an empty intent batch alone",
      async () => {
        // The bare shape: nothing rides the batch but the account's own call, so the whole tx is
        // the entrypoint overhead plus the gate plus that one call — what the gas inventory
        // differences the gate's cost out of.
        const fresh = await freshFundedUser()
        const registrant = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(registrant)
        // Nothing else rides the batch, so the account authorizes no intents at all.
        const intents: Fr[] = []
        const authorizeCall = (
          await Contract.at(fresh.account.getAddress(), accountArtifact, wallet).methods
            .authorize_intents!(padIntentHashes(intents)).request()
        ).calls[0]!

        const payload = await buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: messageRailAlt.railId,
          policy: messageRailAlt.policy,
          user: fresh.account.getAddress(),
          innerCalls: [authorizeCall],
          classWitnesses: [await classWitnessFor(await fresh.account.getContractInstance())],
          intentHashes: intents,
          combinedAuthWitness: await fresh.provider.createAuthWit(
            await intentsAuthWitHash(fresh.account, intents),
          ),
          gate: registrationGate(registrant, { leafIndex }),
        })

        const flavor = "subscribe[registration,authorize_intents]"
        await wallet.sendTx(
          payload,
          withClaimFpcGasRecord(
            flavor,
            payload,
            sendOptsFor(fresh.account, messageRailAlt, flavor),
          ),
        )
      },
      TIMEOUT * 2,
    )

    it(
      "onboards a user whose first batch is a request link's announce",
      async () => {
        // The wallet's first short request link from an account with no subscription yet.
        const fresh = await freshFundedUser()
        const registrant = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(registrant)
        const innerCalls = (
          await (
            await linkAnnounceInteraction(
              wallet,
              contractService,
              LinkKind.Request,
              randomLinkKey(),
              new TextEncoder().encode("a synthetic request packet"),
            )
          ).request()
        ).calls

        const payload = await buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: messageRailAlt.railId,
          policy: messageRailAlt.policy,
          user: fresh.account.getAddress(),
          innerCalls,
          classWitnesses: [],
          gate: registrationGate(registrant, { leafIndex }),
        })

        const flavor = "subscribe[registration,link_locator.announce]"
        await wallet.sendTx(
          payload,
          withClaimFpcGasRecord(
            flavor,
            payload,
            sendOptsFor(fresh.account, messageRailAlt, flavor),
          ),
        )
      },
      TIMEOUT * 2,
    )

    it(
      "admits one key on both registration-gated rails from one message, then refuses a repeat on either",
      async () => {
        // The gate never consumes the message, so the same leaf admits this key on each
        // registration-gated rail. Each rail's one-subscription nullifier keys on the key, so a
        // repeat on either rail fails, even for another L2 address.
        const registrant = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(registrant)
        const subscribe = async (rail: ClaimFpcRailPolicy, account: ObsidionAccount) =>
          wallet.sendTx(
            await buildClaimSubscribePayload({
              fpcAddress: fpc.fpcAddress,
              fpcArtifact: fpc.fpcArtifact,
              railId: rail.railId,
              policy: rail.policy,
              user: account.getAddress(),
              innerCalls: [(await token.methods.noop().request()).calls[0]!],
              gate: registrationGate(registrant, { leafIndex }),
            }),
            sendOptsFor(account, rail),
          )
        // The wallet reads each rail's subscription from chain by the key alone.
        const subscribed = (rail: ClaimFpcRailPolicy) =>
          claimFpcRegistrationSubscribed(
            wallet.node,
            fpc.fpcAddress,
            bootstrapKeyProof(BigInt(registrant.bootstrapPk)).keyWitness,
            rail.railId,
          )
        expect(await subscribed(messageRail)).toBe(false)
        await subscribe(messageRail, (await freshFundedUser()).account)
        expect(await subscribed(messageRail)).toBe(true)
        expect(await subscribed(messageRailAlt)).toBe(false)
        await subscribe(messageRailAlt, (await freshFundedUser()).account)
        expect(await subscribed(messageRailAlt)).toBe(true)
        await expect(subscribe(messageRail, (await freshFundedUser()).account)).rejects.toThrow()
        await expect(subscribe(messageRailAlt, (await freshFundedUser()).account)).rejects.toThrow()
      },
      TIMEOUT * 4,
    )

    it(
      "refuses a message sent by an L1 address other than the pinned portal",
      async () => {
        // The content is not a secret — anyone willing to pay L1 gas can put it in the Inbox. The
        // pinned sender is the whole difference between that and a real attestation.
        const stranger = await freshFundedUser()
        const registrant = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(registrant, 4)
        await expect(
          wallet.sendTx(
            await buildClaimSubscribePayload({
              fpcAddress: fpc.fpcAddress,
              fpcArtifact: fpc.fpcArtifact,
              railId: messageRailAlt.railId,
              policy: messageRailAlt.policy,
              user: stranger.account.getAddress(),
              innerCalls: [(await token.methods.noop().request()).calls[0]!],
              gate: registrationGate(registrant, {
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
      "refuses a message about a bootstrap key other than the one proven",
      async () => {
        // The gate hashes the proven key's address into the content, so pointing a subscribe at
        // someone else's leaf recomputes a different content and the leaf is not in the tree.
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
              gate: registrationGate(mine, { leafIndex }),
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
              gate: registrationGate(msgRegistrant, {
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
      "refuses a key proof made with another key, then admits the owner's own",
      async () => {
        // Every message witness is public, and so is the bootstrap PUBKEY. This is the batch a
        // stranger can build from them: the owner's real message and pubkey, and a key witness from
        // a key they actually hold. Only the owner's key proves, which is the whole of what the
        // message does not say.
        const owner = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(owner)
        const user = (await freshFundedUser()).account
        const common = {
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: messageRailAlt.railId,
          policy: messageRailAlt.policy,
          user: user.getAddress(),
          innerCalls: [(await token.methods.noop().request()).calls[0]!],
        }
        await expect(
          wallet.sendTx(
            await buildClaimSubscribePayload({
              ...common,
              gate: registrationGate(
                owner,
                { leafIndex },
                { proveWith: makeTestRegistrant().bootstrapPk },
              ),
            }),
            sendOptsFor(user, messageRailAlt),
          ),
        ).rejects.toThrow()

        // The same batch with the owner's own key: no account call, no authwit, nothing but the
        // witnesses — the shape an account subscribes with after an FPC redeploy.
        await wallet.sendTx(
          await buildClaimSubscribePayload({
            ...common,
            gate: registrationGate(owner, { leafIndex }),
          }),
          sendOptsFor(user, messageRailAlt),
        )
        expect(
          Boolean(
            (
              await fpcContract.methods
                .has_subscription(user.getAddress(), messageRailAlt.railId)
                .simulate({ from: user.getAddress() })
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
        // witnesses re-derive from the master secret and chain data, so a wallet rebuilt from them
        // keeps its subscription without needing the message again.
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
})
