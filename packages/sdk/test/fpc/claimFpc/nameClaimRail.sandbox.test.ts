/**
 * ClaimFPC e2e: the four-rail test FPC's NameClaim-gated rails, followed through one user's
 * subscription: the claim, follow-up sponsorships, the anchor bound on the window `subscribe` opens,
 * rail independence, and the negative paths that
 * spend or probe that subscription. Serial by construction: several tests assert the allowance left
 * by the ones before them.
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
import { escrowTerms } from "../../utils/paylink/escrowTerms.js"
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

/** How far past its anchor a ClaimFPC tx stays includable (libs/fpc `MAX_AUTHORIZATION_TTL_SECONDS`). */
const CLAIM_FPC_TX_TTL_SECONDS = 3600n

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

  it(
    "claim + first transfer in one sponsored tx",
    async () => {
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        1,
      )
      // The account needs no setup: its first batch authorizes intents like any other.
      const payload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        gate: nameClaimGate(witness),
      })

      // Not recorded: the shipped NameClaim rail admits the SIPA publish alone, so a NameClaim
      // subscribe carrying a transfer is a fixture convenience, not a shape the table should
      // price. The registration-gated cases below record the real first-tx shapes.
      await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        fee: claimFpcSponsoredFee(sponsoredRail.policy, []),
      })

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
    "subscribe: the window it opens cannot start more than one hour before the block including it",
    async () => {
      // A prover picks the anchor block, up to MAX_TX_LIFETIME (24h) behind inclusion. Stamped
      // from an unbounded anchor, `refilled_at` could sit a whole refill period in the past and the
      // first refill would fire at once: two windows for one. `subscribe` pulls the tx's include-by
      // deadline in to one hour past its anchor, the same bound `sponsor` and `refuel` set, and
      // the kernel's expiration on the simulated tx is where that shows.
      const { account, provider } = await freshFundedUser()
      const freshBootstrap = ("0x" + Fr.random().toBuffer().toString("hex")) as Hex
      const { witness } = await makeNameClaimWitness(
        account.getAddress(),
        NAME_HASH,
        freshBootstrap,
      )
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        account,
        provider,
        1,
      )
      const authorizeCall = (
        await Contract.at(account.getAddress(), accountArtifact, wallet).methods.authorize_intents!(
          padIntentHashes([intentHash]),
        ).request()
      ).calls[0]!
      const payload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: account.getAddress(),
        innerCalls: [authorizeCall, call],
        classWitnesses: [await classWitnessFor(await account.getContractInstance()), undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        gate: nameClaimGate(witness),
      })

      const simulated = await wallet.simulateTx(payload, {
        from: NO_FROM,
        sendMessagesAs: account.getAddress(),
        additionalScopes: [account.getAddress()],
        skipTxValidation: true,
        skipFeeEnforcement: true,
        fee: claimFpcSponsoredFee(sponsoredRail.policy, []),
      })
      const anchorTimestamp =
        simulated.publicInputs.constants.anchorBlockHeader.globalVariables.timestamp
      expect(simulated.publicInputs.expirationTimestamp).toBe(
        anchorTimestamp + CLAIM_FPC_TX_TTL_SECONDS,
      )
    },
    TIMEOUT,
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
    "sponsors a bare authorize_intents batch (the account call's standalone measurement)",
    async () => {
      // A minimal one-call batch: authorizes an intent nothing consumes. Real shape for
      // pre-authorizing a later tx, and the gas recorder's standalone datum for
      // authorize_intents (whole tx minus the computed base = the call's marginal).
      const intentHash = Fr.random()
      const combinedWitness = await userAuthProvider.createAuthWit(
        await intentsAuthWitHash(user, [intentHash]),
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
      const paylinkKeys = await derivePaylinkKeys({
        secretKey: Fr.random(),
        fallbackSecret: Fr.random(),
      })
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
      const depositCall = (await escrow.methods.deposit!(...depositArgs).request()).calls[0]!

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
        await intentsAuthWitHash(user, [intentHash]),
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
      const claimInteraction = escrow.methods.claim!(
        user.getAddress(),
        Fr.random(),
        emptyTransferMeta(),
        await escrowTerms(escrow, user.getAddress()),
      )
      const claimCall = (await claimInteraction.request()).calls[0]!
      const claimIntentHash = await computeAuthWitMessageHash(
        { caller: fpc.fpcAddress, action: claimInteraction },
        { chainId: user.getChainId(), version: user.getVersion() },
      )
      const claimWitness = await userAuthProvider.createAuthWit(
        await intentsAuthWitHash(user, [claimIntentHash]),
      )
      const claimAuthCall = (
        await accountContract.methods.authorize_intents!(
          padIntentHashes([claimIntentHash]),
        ).request()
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
      const paylinkKeys = await derivePaylinkKeys({
        secretKey: Fr.random(),
        fallbackSecret: Fr.random(),
      })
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
          (await escrow.methods.deposit!(...depositArgs).request()).calls[0]!,
        ],
        classWitnesses: [accountWitness, emailWitness],
        intentHashes: [pullIntent],
        combinedAuthWitness: await userAuthProvider.createAuthWit(
          await intentsAuthWitHash(user, [pullIntent]),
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
      const claimInteraction = escrow.methods.claim!(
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
        await escrowTerms(escrow, user.getAddress()),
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
          await intentsAuthWitHash(user, [claimIntentHash]),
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

  afterAll(() => {
    // generateZkJwtFixtureForCaller installs the Google/Apple JWKS fetch interceptor.
    restoreFetch()
  })
})
