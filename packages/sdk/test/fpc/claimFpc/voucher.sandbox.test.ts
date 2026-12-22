import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, type BaseAccount } from "@aztec-labs/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { ExecutionPayload, TxHash } from "@aztec-labs/stdlib/tx"
import { ClaimFPCContract } from "@obsidion/contracts"
import {
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  padIntentHashes,
} from "../../../src/feePaymentMethod/index.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { readClaimFpcSubscriptionNotes } from "../../../src/services/claimFpc/claimFpcSpends.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT } from "../../utils/index.js"
import {
  TEST_RAIL_REGISTERED,
  type ClaimFPCFixture,
  classWitnessFor,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  noGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_VOUCHER,
  voucherRailSpec,
} from "../../utils/claimFpc/claimFpcFixture.js"
import { withClaimFpcGasRecord } from "../../utils/claimFpc/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../../utils/claimFpc/claimFpcShapes.js"
import {
  BOOTSTRAP_PK,
  NAME_HASH,
  TRANSFER_AMOUNT,
  buildAuthorizeIntentsCall,
  buildSponsoredTransfer,
  freshFundedUser,
  s,
  setupClaimFpcSuite,
} from "./suite.js"

describe("ClaimFPC: rail-scoped sponsorship (e2e)", () => {
  let wallet: ObsidionWalletTest
  let admin: BaseAccount
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let accountArtifact: ContractArtifact
  let accountWitness: ClassWitnessInput

  beforeAll(async () => {
    await setupClaimFpcSuite({ fourRailFpc: false })
    ;({
      wallet,
      admin,
      sponsoredFeePaymentMethod,
      user,
      userAuthProvider,
      accountArtifact,
      accountWitness,
    } = s)
  }, TIMEOUT)

  describe("voucher rail: a subscription minted by a gift", () => {
    let vfpc: ClaimFPCFixture
    let vfpcContract: ClaimFPCContract
    let openRail: ClaimFpcRailPolicy
    let voucherRail: ClaimFpcRailPolicy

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

    async function giftPayload(
      sender: AztecAddress,
      from: AztecAddress,
      fromRail: ClaimFpcRailPolicy,
      to: AztecAddress,
      toRail: ClaimFpcRailPolicy,
    ): Promise<ExecutionPayload> {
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
      const flavor = "sponsor[authorize_intents,test_token.transfer]"
      await wallet.sendTx(payload, sendAs(holder.getAddress(), voucherRail, flavor))
    }

    beforeAll(async () => {
      vfpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([openRailSpec({ maxTx: 12 }), voucherRailSpec()]),
      )
      openRail = fixtureRail(vfpc, TEST_RAIL_REGISTERED)
      voucherRail = fixtureRail(vfpc, TEST_RAIL_VOUCHER)
      vfpcContract = ClaimFPCContract.at(vfpc.fpcAddress, vfpc.fpcArtifact, wallet)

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
        const giftNotes = notes.filter((n) => n.txHash === giftTx.toString())
        expect(Math.min(...giftNotes.map((n) => n.uses))).toBe(before - 2)
        expect(Math.max(...notes.map((n) => n.uses))).toBe(11)
        expect(new Set(notes.map((n) => n.refilledAt)).size).toBe(1)
        expect(Math.min(...notes.map((n) => n.uses))).toBe(await usesOf(me, openRail))
      },
      TIMEOUT * 2,
    )

    it(
      "refuses a gift into a rail that refills",
      async () => {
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
        expect(await holdsNote(holder.getAddress(), voucherRail)).toBe(false)
        await gift(holder.getAddress())
        await gift(holder.getAddress())
        expect(await usesOf(holder.getAddress(), voucherRail)).toBe(2)
        expect(await holdsNote(holder.getAddress(), openRail)).toBe(false)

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
