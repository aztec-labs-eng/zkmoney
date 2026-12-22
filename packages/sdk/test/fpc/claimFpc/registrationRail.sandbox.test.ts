import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec-labs/constants"
import type { ArrayType, ContractArtifact } from "@aztec-labs/stdlib/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import type { TxHash } from "@aztec-labs/stdlib/tx"
import {
  type TestTokenContract,
  ClaimFPCContract,
  type ContractService,
  DEFAULT_CONTRACTS,
  getHardcodedArtifact,
  registerContractInPXE,
} from "@obsidion/contracts"
import { claimFpcRegistrationSubscribed } from "../../../src/services/migration/migrationBootstrap.js"
import { bootstrapKeyProof } from "../../../src/feePaymentMethod/claimFpc/bootstrapKeyWitness.js"
import {
  type ClaimFpcRailPolicy,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  padIntentHashes,
} from "../../../src/feePaymentMethod/index.js"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT } from "../../utils/index.js"
import {
  linkAnnounceInteraction,
  linkAnnounceInteractions,
  LinkKind,
  randomLinkKey,
} from "../../../src/services/paylink/link/linkLocator.js"
import {
  findLinkRecord,
  linkRecordPayloads,
  MAX_LINK_RECORD_BYTES,
} from "../../../src/services/paylink/link/linkRecord.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  makeTestRegistrant,
  registrationGate,
  type TestRegistrant,
} from "../../utils/claimFpc/claimFpcFixture.js"
import { withClaimFpcGasRecord } from "../../utils/claimFpc/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../../utils/claimFpc/claimFpcShapes.js"
import {
  TRANSFER_AMOUNT,
  buildSponsoredTransfer,
  deliverRegistrationMessage,
  freshFundedUser,
  intentsAuthWitHash,
  railMaxTx,
  ownContractService,
  s,
  setupClaimFpcSuite,
} from "./suite.js"

describe("ClaimFPC: rail-scoped sponsorship (e2e)", () => {
  let wallet: ObsidionWalletTest
  let token: TestTokenContract
  let fpc: ClaimFPCFixture
  let fpcContract: ClaimFPCContract
  let accountArtifact: ContractArtifact
  let sponsoredRail: ClaimFpcRailPolicy
  let messageRail: ClaimFpcRailPolicy
  let messageRailAlt: ClaimFpcRailPolicy
  let contractService: ContractService

  beforeAll(async () => {
    await setupClaimFpcSuite({ fourRailFpc: true })
    ;({
      wallet,
      token,
      fpc,
      fpcContract,
      accountArtifact,
      sponsoredRail,
      messageRail,
      messageRailAlt,
      contractService,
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
        const fresh = await freshFundedUser()
        const registrant = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(registrant)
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
      "onboards a user whose first batch is a split's largest record, all its parts in one tx",
      async () => {
        const fresh = await freshFundedUser()
        const registrant = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(registrant)
        const key = randomLinkKey()
        const record = {
          version: 1,
          bytes: crypto.getRandomValues(new Uint8Array(MAX_LINK_RECORD_BYTES)),
        }
        const parts = linkRecordPayloads(record)
        const announces = await linkAnnounceInteractions(
          wallet,
          contractService,
          LinkKind.Split,
          key,
          parts,
        )
        const innerCalls = (await Promise.all(announces.map((a) => a.request()))).flatMap(
          (r) => r.calls,
        )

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

        const flavor = `subscribe[registration,${parts
          .map(() => "link_locator.announce")
          .join(",")}]`
        await wallet.sendTx(
          payload,
          withClaimFpcGasRecord(
            flavor,
            payload,
            sendOptsFor(fresh.account, messageRailAlt, flavor),
          ),
        )

        expect(
          await findLinkRecord(wallet.node, contractService, LinkKind.Split, key.seed),
        ).toEqual(record)
      },
      TIMEOUT * 2,
    )

    it(
      "onboards a user whose first batch is a full noticeboard post",
      async () => {
        const fresh = await freshFundedUser()
        const registrant = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(registrant)
        const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.noticeboard)
        const instance = await getContractInstanceFromInstantiationParams(artifact, {
          salt: new Fr(0n),
        })
        await registerContractInPXE(wallet.pxe, instance, artifact)
        const tags = artifact.functions.find((fn) => fn.name === "post")!.parameters[0]!
        const posts = (tags.type as ArrayType).length
        const innerCalls = (
          await Contract.at(instance.address, artifact, wallet).methods.post!(
            Array.from({ length: posts }, () => Fr.random()),
            Array.from({ length: posts }, () =>
              Array.from({ length: PRIVATE_LOG_CIPHERTEXT_LEN }, () => Fr.random()),
            ),
            posts,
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

        const flavor = "subscribe[registration,noticeboard.post]"
        const sent = await wallet.sendTx(
          payload,
          withClaimFpcGasRecord(
            flavor,
            payload,
            sendOptsFor(fresh.account, messageRailAlt, flavor),
          ),
        )
        const txHash = (sent as { receipt: { txHash: TxHash } }).receipt.txHash
        const effect = await wallet.node.getTxEffect(txHash)
        expect(effect!.data.privateLogs).toHaveLength(posts + 1)
      },
      TIMEOUT * 2,
    )

    it(
      "admits one key on both registration-gated rails from one message, then refuses a repeat on either",
      async () => {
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
        const freshWallet = await ObsidionWalletTest.create(
          wallet.node,
          { dataDirectory: `pxe-registration-resync-${Date.now()}` },
          undefined,
          { contractService: ownContractService },
        )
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

        await wallet.advance()
        const usesAfter = Number(
          (
            await fpcContract.methods
              .get_subscription_uses(msgUser.getAddress(), messageRail.railId)
              .simulate({ from: msgUser.getAddress() })
          ).result,
        )
        expect(usesBefore - usesAfter).toBe(1)
      },
      TIMEOUT * 3,
    )
  })
})
