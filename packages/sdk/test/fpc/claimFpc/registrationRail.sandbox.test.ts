/**
 * ClaimFPC e2e: the four-rail test FPC's registration-gated rails, where onboarding rides the
 * portal's L1->L2 message.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec-labs/constants"
import type { ArrayType, ContractArtifact } from "@aztec-labs/stdlib/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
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
  fixtureRail,
  makeTestClaimFpcConfig,
  makeTestRegistrant,
  openRailSpec,
  registrationGate,
  setupClaimFPC,
  type TestRegistrant,
} from "../../utils/claimFpc/claimFpcFixture.js"
import {
  MESSAGE_RAIL,
  SUITE_ALLOWANCE,
  TRANSFER_AMOUNT,
  buildSponsoredTransfer,
  deliverRegistrationMessage,
  feeLimitOf,
  freshFundedUser,
  ownContractService,
  s,
  setupClaimFpcSuite,
  spendable,
  txHashOf,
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

    const sendOptsFor = (account: ObsidionAccount) => ({
      from: NO_FROM,
      sendMessagesAs: account.getAddress(),
      additionalScopes: [account.getAddress()],
    })

    const noopCall = async () => (await token.methods.noop().request()).calls[0]!

    const hasAllowance = async (who: ObsidionAccount, rail: ClaimFpcRailPolicy) =>
      Boolean(
        (
          await fpcContract.methods
            .has_allowance(who.getAddress(), rail.railId)
            .simulate({ from: who.getAddress() })
        ).result,
      )

    it(
      "onboards a user on the portal's message plus their key proof, with a transfer",
      async () => {
        // No NameClaim anywhere: what admits this user is one L1->L2 message the pinned portal
        // sent about their bootstrap key, plus a proof that they hold that key.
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

        const sent = await wallet.sendTx(payload, sendOptsFor(msgUser))

        expect(await spendable(msgUser.getAddress(), messageRail)).toBe(
          SUITE_ALLOWANCE - (await feeLimitOf(txHashOf(sent))),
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

        const sent = await wallet.sendTx(payload, sendOptsFor(fresh.account))

        expect(await spendable(fresh.account.getAddress(), messageRailAlt)).toBe(
          SUITE_ALLOWANCE - (await feeLimitOf(txHashOf(sent))),
        )
      },
      TIMEOUT * 2,
    )

    it(
      "onboards a user whose first batch is a split's largest record, all its parts in one tx",
      async () => {
        // A split's first publish from an account with no subscription yet: every part of the
        // record rides the batch, and the gate is the entrypoint's own call, not a batched one.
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

        await wallet.sendTx(payload, sendOptsFor(fresh.account))

        expect(
          await findLinkRecord(wallet.node, contractService, LinkKind.Split, key.seed),
        ).toEqual(record)
      },
      TIMEOUT * 2,
    )

    it(
      "onboards a user whose first batch is a full noticeboard post",
      async () => {
        // A registration's recovery entries: one `post` at the most posts a call takes.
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

        const sent = await wallet.sendTx(payload, sendOptsFor(fresh.account))
        const effect = await wallet.node.getTxEffect(txHashOf(sent))
        // One log per post, plus the allowance note's delivery log.
        expect(effect!.data.privateLogs).toHaveLength(posts + 1)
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
              innerCalls: [await noopCall()],
              gate: registrationGate(registrant, { leafIndex }),
            }),
            sendOptsFor(account),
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
        await expect(subscribe(messageRail, (await freshFundedUser()).account)).rejects.toThrow(
          /Existing nullifier/,
        )
        await expect(subscribe(messageRailAlt, (await freshFundedUser()).account)).rejects.toThrow(
          /Existing nullifier/,
        )
      },
      TIMEOUT * 4,
    )

    it(
      "admits a key on another ClaimFPC from the same message, and on none from a message to an FPC",
      async () => {
        // Every ClaimFPC of a rollup names one recipient, so a registered user needs no new
        // attestation when the FPC is replaced. A message to an FPC's own address opens no rail.
        const other = await setupClaimFPC(
          wallet,
          s.admin,
          s.sponsoredFeePaymentMethod,
          await makeTestClaimFpcConfig([
            openRailSpec({ name: MESSAGE_RAIL, gate: "registration" }),
          ]),
        )
        const otherRail = fixtureRail(other, MESSAGE_RAIL)
        const registrant = makeTestRegistrant()
        const { leafIndex } = await deliverRegistrationMessage(registrant)
        const subscribe = async (
          on: ClaimFPCFixture,
          rail: ClaimFpcRailPolicy,
          gate: ReturnType<typeof registrationGate>,
        ) => {
          const { account } = await freshFundedUser()
          return wallet.sendTx(
            await buildClaimSubscribePayload({
              fpcAddress: on.fpcAddress,
              fpcArtifact: on.fpcArtifact,
              railId: rail.railId,
              policy: rail.policy,
              user: account.getAddress(),
              innerCalls: [await noopCall()],
              gate,
            }),
            sendOptsFor(account),
          )
        }

        await subscribe(fpc, messageRail, registrationGate(registrant, { leafIndex }))
        await subscribe(other, otherRail, registrationGate(registrant, { leafIndex }))

        const direct = makeTestRegistrant()
        const toFpc = await deliverRegistrationMessage(direct, { recipient: other.fpcAddress })
        await expect(
          subscribe(other, otherRail, registrationGate(direct, { leafIndex: toFpc.leafIndex })),
        ).rejects.toThrow(/No L1 to L2 message found/)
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
        const { leafIndex } = await deliverRegistrationMessage(registrant, { senderIndex: 4 })
        await expect(
          wallet.sendTx(
            await buildClaimSubscribePayload({
              fpcAddress: fpc.fpcAddress,
              fpcArtifact: fpc.fpcArtifact,
              railId: messageRailAlt.railId,
              policy: messageRailAlt.policy,
              user: stranger.account.getAddress(),
              innerCalls: [await noopCall()],
              gate: registrationGate(registrant, { leafIndex }),
            }),
            sendOptsFor(stranger.account),
          ),
        ).rejects.toThrow(/No L1 to L2 message found/)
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
              innerCalls: [await noopCall()],
              gate: registrationGate(mine, { leafIndex }),
            }),
            sendOptsFor(claimant.account),
          ),
        ).rejects.toThrow(/No L1 to L2 message found/)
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
              innerCalls: [await noopCall()],
              gate: registrationGate(msgRegistrant, { leafIndex: msgLeafIndex }),
            }),
            sendOptsFor(stranger.account),
          ),
        ).rejects.toThrow(/Invalid arguments size/)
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
          innerCalls: [await noopCall()],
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
            sendOptsFor(user),
          ),
        ).rejects.toThrow(/not the bootstrap key/)

        // The same batch with the owner's own key: no account call, no authwit, nothing but the
        // witnesses — the shape an account subscribes with after an FPC redeploy.
        await wallet.sendTx(
          await buildClaimSubscribePayload({
            ...common,
            gate: registrationGate(owner, { leafIndex }),
          }),
          sendOptsFor(user),
        )
        expect(await hasAllowance(user, messageRailAlt)).toBe(true)
      },
      TIMEOUT * 2,
    )

    it(
      "sponsors from a fresh PXE that re-synced the note, with no new message",
      async () => {
        // The phone-in-the-ocean case. The note delivers `onchain_unconstrained`, and the rail's
        // witnesses re-derive from the master secret and chain data, so a wallet rebuilt from them
        // keeps its subscription without needing the message again.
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

        // Discovery alone, before spending anything: the note is back from chain data.
        expect(
          Boolean(
            (
              await ClaimFPCContract.at(fpc.fpcAddress, fpc.fpcArtifact, freshWallet)
                .methods.has_allowance(restored.getAddress(), messageRail.railId)
                .simulate({ from: restored.getAddress() })
            ).result,
          ),
        ).toBe(true)

        const before = await spendable(msgUser.getAddress(), messageRail)
        const sent = await freshWallet.sendTx(
          await buildClaimSponsorPayload({
            fpcAddress: fpc.fpcAddress,
            fpcArtifact: fpc.fpcArtifact,
            railId: messageRail.railId,
            policy: messageRail.policy,
            user: restored.getAddress(),
            innerCalls: [await noopCall()],
          }),
          sendOptsFor(restored),
        )

        // The batch landed through the fresh wallet, so the reading wallet moves to its block.
        await wallet.advance()
        expect(before - (await spendable(msgUser.getAddress(), messageRail))).toBe(
          await feeLimitOf(txHashOf(sent)),
        )
      },
      TIMEOUT * 3,
    )
  })
})
