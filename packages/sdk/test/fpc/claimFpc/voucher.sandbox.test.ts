/**
 * ClaimFPC e2e: the voucher rail, on an FPC of its own. A gift mints a note that pays for one batch
 * of an address that never subscribed, and costs the gifter the voucher's worth.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, type BaseAccount } from "@aztec-labs/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact, FunctionCall } from "@aztec-labs/stdlib/abi"
import type { ExecutionPayload, TxHash } from "@aztec-labs/stdlib/tx"
import { ClaimFPCContract } from "@obsidion/contracts"
import {
  type ClaimFpcRail,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  padIntentHashes,
} from "../../../src/feePaymentMethod/index.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { readClaimFpcAllowanceNotes } from "../../../src/services/claimFpc/claimFpcSpends.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT } from "../../utils/index.js"
import {
  AZTEC,
  TEST_RAIL_REGISTERED,
  TEST_RAIL_VOUCHER,
  type ClaimFPCFixture,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  noGate,
  openRailSpec,
  setupClaimFPC,
} from "../../utils/claimFpc/claimFpcFixture.js"
import {
  BOOTSTRAP_PK,
  NAME_HASH,
  TRANSFER_AMOUNT,
  buildAuthorizeIntentsCall,
  buildSponsoredTransfer,
  feeLimitOf,
  freshFundedUser,
  s,
  setupClaimFpcSuite,
  txHashOf,
} from "./suite.js"

/** What one voucher pays for: a batch of up to this much AZTEC. */
const VOUCHER_WORTH = 20n * AZTEC
/** A rail with the open rail's gate and terms that relays one L1 call. */
const LIMITED_RAIL = "limited"

describe("ClaimFPC: rail-scoped sponsorship (e2e)", () => {
  let wallet: ObsidionWalletTest
  let admin: BaseAccount
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let accountArtifact: ContractArtifact

  beforeAll(async () => {
    await setupClaimFpcSuite({ fourRailFpc: false })
    ;({ wallet, admin, sponsoredFeePaymentMethod, user, userAuthProvider, accountArtifact } = s)
  }, TIMEOUT)

  describe("voucher rail: an allowance minted by a gift", () => {
    // Rail 0 relays any L1 call, rail 1 is the voucher rail the gifts land on, and rail 2 relays
    // one L1 call.
    let vfpc: ClaimFPCFixture
    let vfpcContract: ClaimFPCContract
    let openRail: ClaimFpcRail
    let voucherRail: ClaimFpcRail
    let limitedRail: ClaimFpcRail

    /** A gift's note is tagged from the recipient to itself, so the recipient's keys must be in the
     * send's scopes beside the sender's -- the way a paylink create scopes its escrow. */
    const sendAs = (who: AztecAddress, recipient?: AztecAddress) => ({
      from: NO_FROM,
      sendMessagesAs: who,
      additionalScopes: recipient ? [who, recipient] : [who],
    })

    /** The most a batch of `who` on `rail` can cost now. */
    const spendableOf = async (who: AztecAddress, rail: ClaimFpcRail): Promise<bigint> =>
      BigInt(
        (await vfpcContract.methods.get_allowance(who, rail.railId).simulate({ from: who })).result,
      )

    const holdsNote = async (who: AztecAddress, rail: ClaimFpcRail): Promise<boolean> =>
      Boolean(
        (await vfpcContract.methods.has_allowance(who, rail.railId).simulate({ from: who })).result,
      )

    /** The FPC's own call that gives `to` a note on `toRail`, paid from `fromRail`. */
    async function giftCall(
      fromRail: ClaimFpcRail,
      to: AztecAddress,
      toRail: ClaimFpcRail,
    ): Promise<FunctionCall> {
      // The typed binding omits `#[only_self]` functions; the artifact still has them.
      const { methods } = Contract.at(vfpc.fpcAddress, vfpc.fpcArtifact, wallet)
      const gift = methods.gift_voucher!(fromRail.railId, to, toRail.railId)
      return (await gift.request()).calls[0]!
    }

    /** A gift as a batch of `sender` on `batchRail` carries it. */
    async function giftPayload(
      sender: AztecAddress,
      batchRail: ClaimFpcRail,
      to: AztecAddress,
      toRail: ClaimFpcRail,
      opts: { fromRail?: ClaimFpcRail; charge?: bigint } = {},
    ): Promise<ExecutionPayload> {
      const call = await giftCall(opts.fromRail ?? batchRail, to, toRail)
      return buildClaimSponsorPayload({
        fpcAddress: vfpc.fpcAddress,
        fpcArtifact: vfpc.fpcArtifact,
        railId: batchRail.railId,
        user: sender,
        innerCalls: [call],
        charge: opts.charge ?? toRail.allowance,
      })
    }

    /** The suite's user gives `to` one voucher, paid from their open-rail allowance. */
    async function gift(to: AztecAddress): Promise<TxHash> {
      const me = user.getAddress()
      const payload = await giftPayload(me, openRail, to, voucherRail)
      return txHashOf(await wallet.sendTx(payload, sendAs(me, to)))
    }

    /** A holder spends a voucher on a transfer: no gate, no subscription of their own. */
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
        user: holder.getAddress(),
        innerCalls: [(await accountCall.request()).calls[0]!, call],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
      })
      await wallet.sendTx(payload, sendAs(holder.getAddress()))
    }

    beforeAll(async () => {
      vfpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([
          openRailSpec(),
          { name: TEST_RAIL_VOUCHER, gate: "none", allowance: VOUCHER_WORTH, refillPeriod: 0n },
          openRailSpec({
            name: LIMITED_RAIL,
            relay: { target: "0x00000000000000000000000000000000deadbeef", selector: "0x12345678" },
          }),
        ]),
      )
      openRail = fixtureRail(vfpc, TEST_RAIL_REGISTERED)
      voucherRail = fixtureRail(vfpc, TEST_RAIL_VOUCHER)
      limitedRail = fixtureRail(vfpc, LIMITED_RAIL)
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
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        gate: nameClaimGate(witness),
      })
      await wallet.sendTx(payload, sendAs(user.getAddress()))
    }, TIMEOUT * 2)

    it(
      "a gift costs the gifter its batch and the voucher's worth, and each note names its tx",
      async () => {
        const me = user.getAddress()
        const { account: holder } = await freshFundedUser()
        const before = await spendableOf(me, openRail)

        const giftTx = await gift(holder.getAddress())

        const after = before - (await feeLimitOf(giftTx)) - VOUCHER_WORTH
        expect(await spendableOf(me, openRail)).toBe(after)
        expect(await spendableOf(holder.getAddress(), voucherRail)).toBe(VOUCHER_WORTH)

        const notes = await readClaimFpcAllowanceNotes(
          wallet,
          vfpc.fpcAddress,
          vfpc.fpcArtifact,
          me,
          openRail.railId,
        )
        // The subscribe wrote the first note of the allowance and the gift the one after it, with
        // the same refill stamp.
        expect(notes.find((n) => n.txHash === giftTx.toString())?.available).toBe(after)
        expect(notes.map((n) => n.available).sort((a, b) => (a < b ? -1 : 1))).toEqual([
          after,
          before,
        ])
        expect(new Set(notes.map((n) => n.refilledAt)).size).toBe(1)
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
        const payload = await giftPayload(me, openRail, other.getAddress(), openRail, {
          charge: VOUCHER_WORTH,
        })
        await expect(wallet.sendTx(payload, sendAs(me, other.getAddress()))).rejects.toThrow(
          /gifted rail must not refill/i,
        )
      },
      TIMEOUT,
    )

    it(
      "charges a gift to the batch's own rail, at the voucher's worth",
      async () => {
        const { account: other } = await freshFundedUser()
        const me = user.getAddress()
        const to = other.getAddress()

        const elsewhere = await giftPayload(me, openRail, to, voucherRail, {
          fromRail: voucherRail,
        })
        await expect(wallet.sendTx(elsewhere, sendAs(me, to))).rejects.toThrow(
          /charge for another rail/i,
        )

        const underpaid = await giftPayload(me, openRail, to, voucherRail, {
          charge: VOUCHER_WORTH - 1n,
        })
        await expect(wallet.sendTx(underpaid, sendAs(me, to))).rejects.toThrow(
          /batch charges differ from the charge paid/i,
        )
        expect(await holdsNote(to, voucherRail)).toBe(false)
      },
      TIMEOUT,
    )

    it(
      "refuses a gift out of a rail that relays one L1 call",
      async () => {
        // A voucher relays any L1 call, so it would lift the rail's limit.
        const { account: other } = await freshFundedUser()
        const me = user.getAddress()
        const to = other.getAddress()
        const { witness } = await makeNameClaimWitness(me, NAME_HASH, BOOTSTRAP_PK)
        const payload = await buildClaimSubscribePayload({
          fpcAddress: vfpc.fpcAddress,
          fpcArtifact: vfpc.fpcArtifact,
          railId: limitedRail.railId,
          user: me,
          innerCalls: [await giftCall(limitedRail, to, voucherRail)],
          charge: VOUCHER_WORTH,
          gate: nameClaimGate(witness),
        })
        await expect(wallet.sendTx(payload, sendAs(me, to))).rejects.toThrow(
          /rail gives no vouchers/,
        )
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
          user: user.getAddress(),
          innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
          intentHashes: [intentHash],
          combinedAuthWitness: combinedWitness,
          gate: noGate(),
        })
        await expect(wallet.sendTx(payload, sendAs(user.getAddress()))).rejects.toThrow(
          /rail admits no subscriptions/i,
        )
      },
      TIMEOUT,
    )

    it(
      "cannot mint a voucher out of the voucher that pays for the batch",
      async () => {
        // The gift costs a voucher's worth, and the batch's fee comes on top: more than the one
        // note that pays for the batch holds.
        const { account: holder } = await freshFundedUser()
        await gift(holder.getAddress())
        const { account: next } = await freshFundedUser()
        const me = holder.getAddress()
        const payload = await giftPayload(me, voucherRail, next.getAddress(), voucherRail)
        await expect(wallet.sendTx(payload, sendAs(me, next.getAddress()))).rejects.toThrow(
          /cost above the allowance/i,
        )
        expect(await holdsNote(next.getAddress(), voucherRail)).toBe(false)
      },
      TIMEOUT * 2,
    )

    it(
      "stacks several gifts as several notes, each one batch",
      async () => {
        const { account: holder, provider } = await freshFundedUser()
        const who = holder.getAddress()
        expect(await holdsNote(who, voucherRail)).toBe(false)
        await gift(who)
        await gift(who)
        // Each note pays for one batch of up to a voucher's worth: two notes are not one of twice.
        expect(await spendableOf(who, voucherRail)).toBe(VOUCHER_WORTH)
        expect(await holdsNote(who, openRail)).toBe(false)

        await spendVoucher(holder, provider, 1)
        expect(await holdsNote(who, voucherRail)).toBe(true)
        await spendVoucher(holder, provider, 2)
        expect(await holdsNote(who, voucherRail)).toBe(false)
        await expect(spendVoucher(holder, provider, 3)).rejects.toThrow(
          /no allowance on this rail/i,
        )
      },
      TIMEOUT * 5,
    )
  })
})
