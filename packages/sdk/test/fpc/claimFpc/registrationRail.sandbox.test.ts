/**
 * ClaimFPC e2e: the four-rail test FPC's registration-gated rails, where onboarding rides the
 * portal's L1->L2 message.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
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
import { OidcKeyRegistryServer } from "../../../src/services/OidcKeyRegistryServer.js"
import { GOOGLE_CLIENT_ID, restoreFetch } from "../../utils/index.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
} from "../../utils/zkJwtFixtureHelpers.js"
import { generateZkJwtFixtureForCaller } from "../../utils/generateZkJwtFixture.js"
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
} from "../../../src/services/paylink/paylinkKeys.js"
import {
  linkAnnounceInteraction,
  LinkKind,
  linkSecret,
  randomLinkSeed,
} from "../../../src/services/linkLocator/linkLocator.js"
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
} from "../../utils/claimFpcFixture.js"
import { withClaimFpcGasCapture, withClaimFpcGasRecord } from "../../utils/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../../utils/claimFpcShapes.js"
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
      "onboards a user on the portal's message plus their binding, with a transfer",
      async () => {
        // No NameClaim anywhere: what admits this user is one L1->L2 message the pinned portal
        // sent about their L1 account, plus that account's signature over this L2 address. Same
        // batch as the NameClaim subscribe above, so the two measurements differ by the gate alone.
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
          await Contract.at(msgUser.getAddress(), accountArtifact, wallet)
            .methods.authorize_intents(padIntentHashes(intentHashes))
            .request()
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
          gate: await registrationGate(msgUser.getAddress(), msgRegistrant, { leafIndex }),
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
          await Contract.at(fresh.account.getAddress(), accountArtifact, wallet)
            .methods.authorize_intents(padIntentHashes(intents))
            .request()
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
          gate: await registrationGate(fresh.account.getAddress(), registrant, { leafIndex }),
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
        const secret = await linkSecret(LinkKind.Request, randomLinkSeed())
        const innerCalls = (
          await (
            await linkAnnounceInteraction(
              wallet,
              contractService,
              secret,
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
          gate: await registrationGate(fresh.account.getAddress(), registrant, { leafIndex }),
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
})
