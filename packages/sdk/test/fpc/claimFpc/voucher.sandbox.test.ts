/**
 * ClaimFPC e2e: the voucher rail, on an FPC of its own. A gift mints a one-use subscription for an
 * address that never subscribed.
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
import { readClaimFpcSubscriptionNotes } from "../../../src/services/claimFpc/claimFpcSpends.js"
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
    await setupClaimFpcSuite({ fourRailFpc: false })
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

  describe("voucher rail: a subscription minted by a gift", () => {
    // Its own FPC: the four rails above fill MAX_RAILS. Rail 0 is an open rail that also commits
    // the gift leaf, rail 1 the voucher rail the gifts land on. Allowance 12 on the open rail: the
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
    async function gift(to: AztecAddress): Promise<TxHash> {
      const me = user.getAddress()
      const payload = await giftPayload(me, me, openRail, to, voucherRail)
      const flavor = "sponsor[claim_fpc.gift_voucher]"
      const sent = await wallet.sendTx(
        payload,
        withClaimFpcGasRecord(flavor, payload, sendAs(me, openRail, flavor, to)),
      )
      return (sent as { receipt: { txHash: TxHash } }).receipt.txHash
    }

    /** A holder spends a voucher on a transfer: no gate, no note of their own. */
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
      const accountCall = account.methods.authorize_intents!(padIntentHashes([intentHash]))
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
      // Not recorded: the shape is the suite's own row.
      const flavor = "sponsor[authorize_intents,test_token.transfer]"
      await wallet.sendTx(payload, sendAs(holder.getAddress(), voucherRail, flavor))
    }

    beforeAll(async () => {
      // Both rails carry the shipped open policy: one BY_ANY leaf, no gift leaf. Gifting works
      // here because BY_ANY reaches the FPC's own `#[only_self]` functions like any other target.
      vfpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([openRailSpec({ maxTx: 12 }), voucherRailSpec()]),
      )
      openRail = fixtureRail(vfpc, TEST_RAIL_REGISTERED)
      voucherRail = fixtureRail(vfpc, TEST_RAIL_VOUCHER)
      vfpcContract = ClaimFPCContract.at(vfpc.fpcAddress, vfpc.fpcArtifact, wallet)

      // The gifter: the suite's user, subscribed on this FPC's open rail with a transfer. The
      // subscription nullifier is siloed per instance, so the same NameClaim opens it here too.
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        500,
        TRANSFER_AMOUNT,
        vfpc.fpcAddress,
      )
      const payload = await buildClaimSubscribePayload({
        fpcAddress: vfpc.fpcAddress,
        fpcArtifact: vfpc.fpcArtifact,
        railId: openRail.railId,
        policy: openRail.policy,
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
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

        // The voucher pays the holder's first tx.
        await spendVoucher(holder, provider, 1)
        expect(await usesOf(holder.getAddress(), voucherRail)).toBe(0)

        // Spent for good: the rail never refills.
        await expect(spendVoucher(holder, provider, 2)).rejects.toThrow(/allowance exhausted/i)
      },
      TIMEOUT * 3,
    )

    it(
      "reads back each note of the allowance with the tx that wrote it",
      async () => {
        const me = user.getAddress()
        const { account: holder } = await freshFundedUser()
        const before = await usesOf(me, openRail)

        const giftTx = await gift(holder.getAddress())

        const notes = await readClaimFpcSubscriptionNotes(
          wallet,
          vfpc.fpcAddress,
          vfpc.fpcArtifact,
          me,
          openRail.railId,
        )
        // The gift spends two uses in one tx; its last note sits two below the one before it.
        const giftNotes = notes.filter((n) => n.txHash === giftTx.toString())
        expect(Math.min(...giftNotes.map((n) => n.uses))).toBe(before - 2)
        // The subscribe wrote the first note of the allowance; every note shares its refill stamp.
        expect(Math.max(...notes.map((n) => n.uses))).toBe(11)
        expect(new Set(notes.map((n) => n.refilledAt)).size).toBe(1)
        expect(Math.min(...notes.map((n) => n.uses))).toBe(await usesOf(me, openRail))
      },
      TIMEOUT * 2,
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
